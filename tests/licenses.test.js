'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const {
  sequelize,
  Company,
  Category,
  Client,
  Contract,
  RecurringService,
  Product,
  ProductManifest,
  ProductPlan,
  ProductInstallation,
  ProductTenant,
  License,
  LicenseEvent,
  LicenseWebhookDelivery,
  AuditLog,
} = require('../src/api/models');
const { verifyToken } = require('../src/services/license-signing.service');
const { today } = require('../src/services/finance-document.helpers');
const { addDays, addMonths } = require('../src/utils/dates');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const trackedUsers = [];
const tokens = {};
const created = { clients: [] };
let nexoon;
let day;
let incomeCategory;
let publicKeyPem;

async function loginAs(roleSlug, key) {
  const entry = await createTestUser({ role: roleSlug });
  trackedUsers.push(entry);
  const res = await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password });
  tokens[key] = res.body.data.accessToken;
}

const api = (method, path, who = 'admin') => request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);
const asProduct = (method, path, creds) => request(app)[method](`/api/v1/integrations${path}`).set('Authorization', `Bearer ${creds.installationId}.${creds.installationSecret}`);
const unique = () => randomUUID().slice(0, 8);

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  day = await today(nexoon.id);
  incomeCategory = await Category.findOne({ where: { companyId: nexoon.id, type: 'income', isActive: true } });
  await loginAs('admin', 'admin');
  await loginAs('finance', 'finance');
  await loginAs('sales', 'sales');
  await loginAs('developer', 'dev');
  publicKeyPem = (await api('get', '/licenses/public-key')).body.data.publicKeyPem;
});

after(async () => {
  const products = await Product.findAll({ where: { companyId: nexoon.id }, attributes: ['id'] });
  const productIds = products.map((p) => p.id);
  const licenses = await License.findAll({ where: { productId: productIds }, attributes: ['id'] });
  await LicenseWebhookDelivery.destroy({ where: { licenseId: licenses.map((l) => l.id) } });
  await LicenseEvent.destroy({ where: { licenseId: licenses.map((l) => l.id) } });
  await RecurringService.update({ licenseId: null }, { where: { licenseId: licenses.map((l) => l.id) } });
  await License.destroy({ where: { productId: productIds } });
  const contracts = await Contract.findAll({ where: { clientId: created.clients }, attributes: ['id'] });
  await RecurringService.destroy({ where: { contractId: contracts.map((c) => c.id) } });
  await Contract.destroy({ where: { clientId: created.clients } });
  const installations = await ProductInstallation.findAll({ where: { productId: productIds }, attributes: ['id'] });
  await LicenseWebhookDelivery.destroy({ where: { installationId: installations.map((i) => i.id) } });
  await ProductTenant.destroy({ where: { installationId: installations.map((i) => i.id) } });
  await ProductInstallation.destroy({ where: { productId: productIds } });
  await ProductPlan.destroy({ where: { productId: productIds } });
  await Product.update({ currentManifestId: null }, { where: { id: productIds } });
  await ProductManifest.destroy({ where: { productId: productIds } });
  await Product.destroy({ where: { id: productIds } });
  await Client.destroy({ where: { id: created.clients }, force: true });
  await AuditLog.destroy({ where: { companyId: nexoon.id, entityType: ['product', 'product_plan', 'product_installation', 'license', 'contract', 'recurring_service'] } });
  await removeTestUsers(trackedUsers);
  await sequelize.close();
});

async function newClient() {
  const client = await Client.create({ companyId: nexoon.id, type: 'company', name: `Cliente ${unique()}`, status: 'client' });
  created.clients.push(client.id);
  return client;
}

/**
 * Producto con manifiesto (14 días de prueba), precios Básico 100.000 y
 * Avanzado 300.000 mensuales en COP, y una instalación de producción.
 */
async function setup({ tenancy = 'single' } = {}) {
  const code = `nex${unique()}`;
  const product = (await api('post', '/products').send({ code, name: 'NexPOS' })).body.data;
  const manifest = {
    manifestVersion: 1,
    productCode: code,
    productName: 'NexPOS',
    productVersion: '2.4.1',
    trialDays: 14,
    features: [{ key: 'sales.basic', name: 'Ventas' }, { key: 'reports.export', name: 'Exportar' }, { key: 'inventory.multi', name: 'Bodegas' }],
    limits: [{ key: 'max_users', name: 'Usuarios' }],
    plans: {
      basic: { name: 'Básico', features: ['sales.basic'], limits: { max_users: 2 } },
      intermediate: { name: 'Intermedio', features: ['sales.basic', 'reports.export'], limits: { max_users: 5 } },
      advanced: { name: 'Avanzado', features: ['*'], limits: { max_users: null } },
    },
    usageMetrics: ['users'],
  };
  assert.equal((await api('post', `/products/${product.id}/manifests`).send({ manifest })).status, 201);
  const price = async (planCode, subtotal) => {
    const res = await api('post', `/products/${product.id}/prices`).send({ planCode, billingCycle: 'monthly', currencyCode: 'COP', subtotal, taxAmount: '0', categoryId: incomeCategory.id });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body.data;
  };
  const basic = await price('basic', '100000');
  const advanced = await price('advanced', '300000');
  const res = await api('post', '/installations').send({
    productId: product.id,
    name: `POS ${unique()}`,
    baseUrl: 'https://pos.cliente.co',
    tenancy,
    environment: 'production',
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const { installation, credentials } = res.body.data;
  return { product, prices: { basic, advanced }, installation, credentials, tenantId: installation.tenants[0]?.id };
}

async function activate(body, who = 'admin') {
  const res = await api('post', '/licenses', who).send(body);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}

async function licensesToken(ctx) {
  const res = await asProduct('get', '/licenses', ctx.credentials);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return verifyToken(res.body.data.token, { publicKeyPem, audience: ctx.product.code });
}

describe('Licencias: activar', () => {
  it('activa una prueba: plan del manifiesto, 14 días, asigna el cliente al tenant y queda en el historial', async () => {
    const ctx = await setup();
    const client = await newClient();
    const license = await activate({ tenantId: ctx.tenantId, clientId: client.id, mode: 'trial', planCode: 'intermediate' });
    assert.deepEqual(
      [license.status, license.effectiveStatus, license.isTrial, license.planCode, license.trialEndsOn, license.validUntil, license.client.id],
      ['trial', 'trial', true, 'intermediate', addDays(day, 14), addDays(day, 14), client.id]
    );
    assert.deepEqual(license.plan.features, ['sales.basic', 'reports.export']);
    assert.deepEqual(license.plan.limits, { max_users: 5 });
    assert.equal(license.contract, null);
    assert.deepEqual(license.events.map((e) => e.event), ['trial_started']);
    const installation = (await api('get', `/installations/${ctx.installation.id}`)).body.data;
    assert.equal(installation.client.id, client.id);
    assert.equal(installation.tenants[0].client.id, client.id);

    const again = await api('post', '/licenses').send({ tenantId: ctx.tenantId, mode: 'trial', planCode: 'basic' });
    assert.equal(again.status, 409);
  });

  it('activa una licencia paga: crea el contrato de suscripción activo y su servicio recurrente con el precio', async () => {
    const ctx = await setup();
    const client = await newClient();
    const license = await activate({ tenantId: ctx.tenantId, clientId: client.id, mode: 'paid', priceId: ctx.prices.advanced.id }, 'sales');
    assert.deepEqual([license.status, license.isTrial, license.planCode, license.startsOn, license.validUntil], ['active', false, 'advanced', day, null]);
    assert.deepEqual(license.plan.features, ['sales.basic', 'reports.export', 'inventory.multi']);
    assert.deepEqual(license.plan.limits, { max_users: null });

    const contract = await Contract.findByPk(license.contract.id);
    assert.deepEqual([contract.clientId, contract.type, contract.status, contract.startDate], [client.id, 'subscription', 'active', day]);
    assert.match(contract.code, /^CTR-/);
    const service = await RecurringService.findByPk(license.recurringService.id);
    assert.deepEqual(
      [service.contractId, service.subtotal, service.currencyCode, service.billingCycle, service.startDate, service.nextBillingDate, service.categoryId],
      [contract.id, '300000.00', 'COP', 'monthly', day, day, incomeCategory.id]
    );
    assert.equal(service.name, 'NexPOS · Plan Avanzado');
    assert.equal(license.recurringService.total, '300000.00');
  });

  it('usa un contrato existente del mismo cliente; rechaza uno de otro cliente', async () => {
    const ctx = await setup();
    const client = await newClient();
    const other = await newClient();
    const foreign = await Contract.create({ companyId: nexoon.id, code: `T-${unique()}`, clientId: other.id, title: 'Ajeno', type: 'subscription', status: 'active', startDate: day });
    const bad = await api('post', '/licenses').send({ tenantId: ctx.tenantId, clientId: client.id, mode: 'paid', priceId: ctx.prices.basic.id, contractId: foreign.id });
    assert.equal(bad.status, 422);
    assert.equal(bad.body.error.details[0].field, 'contractId');
    // La transacción se revirtió: el tenant sigue sin cliente.
    assert.equal((await ProductTenant.findByPk(ctx.tenantId)).clientId, null);

    const mine = await Contract.create({ companyId: nexoon.id, code: `T-${unique()}`, clientId: client.id, title: 'Marco', type: 'subscription', status: 'active', startDate: day });
    const license = await activate({ tenantId: ctx.tenantId, clientId: client.id, mode: 'paid', priceId: ctx.prices.basic.id, contractId: mine.id });
    assert.equal(license.contract.id, mine.id);
  });

  it('multi-tenant: un tenant del heartbeat necesita cliente; no se cambia el de un tenant que ya tiene', async () => {
    const ctx = await setup({ tenancy: 'multi' });
    await asProduct('post', '/heartbeat', ctx.credentials).send({ productVersion: '2.4.1', environment: 'production', tenants: [{ tenantRef: 'clinica-sol', usage: { users: 3 } }] });
    const tenant = await ProductTenant.findOne({ where: { installationId: ctx.installation.id, tenantRef: 'clinica-sol' } });
    const noClient = await api('post', '/licenses').send({ tenantId: tenant.id, mode: 'trial', planCode: 'basic' });
    assert.equal(noClient.status, 422);
    const client = await newClient();
    const license = await activate({ tenantId: tenant.id, clientId: client.id, mode: 'trial', planCode: 'basic' });
    assert.deepEqual(license.usage.values, { users: 3 });
    await api('post', `/licenses/${license.id}/cancel`).send({ reason: 'Prueba de cambio' });
    const other = await newClient();
    const mismatch = await api('post', '/licenses').send({ tenantId: tenant.id, clientId: other.id, mode: 'trial', planCode: 'basic' });
    assert.equal(mismatch.status, 422);
    const installation = await ProductInstallation.findByPk(ctx.installation.id);
    assert.equal(installation.clientId, null);
  });

  it('no activa en instalaciones revocadas ni productos retirados; respeta los permisos', async () => {
    const ctx = await setup();
    const client = await newClient();
    assert.equal((await api('post', '/licenses', 'finance').send({ tenantId: ctx.tenantId, clientId: client.id, mode: 'trial', planCode: 'basic' })).status, 403);
    assert.equal((await api('get', '/licenses', 'dev')).status, 403);
    assert.equal((await api('get', '/licenses', 'finance')).status, 200);
    await api('patch', `/products/${ctx.product.id}`).send({ status: 'retired' });
    assert.equal((await api('post', '/licenses').send({ tenantId: ctx.tenantId, clientId: client.id, mode: 'trial', planCode: 'basic' })).status, 409);
    await api('patch', `/products/${ctx.product.id}`).send({ status: 'active' });
    await api('post', `/installations/${ctx.installation.id}/revoke`).send({ reason: 'Fin del servicio' });
    assert.equal((await api('post', '/licenses').send({ tenantId: ctx.tenantId, clientId: client.id, mode: 'trial', planCode: 'basic' })).status, 409);
  });
});

describe('Licencias: token firmado para el producto', () => {
  it('GET /integrations/licenses: JWT EdDSA verificable con la llave pública, con el plan resuelto y 72 horas de vigencia', async () => {
    const ctx = await setup();
    assert.equal(ctx.credentials.env.NEXCORE_LICENSE_PUBLIC_KEY, publicKeyPem);
    const empty = await licensesToken(ctx);
    assert.deepEqual(empty.licenses, []);

    const client = await newClient();
    await activate({ tenantId: ctx.tenantId, clientId: client.id, mode: 'trial', planCode: 'basic' });
    const payload = await licensesToken(ctx);
    assert.deepEqual([payload.iss, payload.aud, payload.sub, payload.exp - payload.iat], ['nexcore', ctx.product.code, ctx.installation.id, 72 * 3600]);
    assert.deepEqual(payload.licenses, [
      { tenantRef: 'default', clientName: client.name, plan: 'basic', status: 'trial', features: ['sales.basic'], limits: { max_users: 2 }, validUntil: addDays(day, 14), graceUntil: null },
    ]);

    const raw = (await asProduct('get', '/licenses', ctx.credentials)).body.data.token;
    const [h, p, s] = raw.split('.');
    const forged = Buffer.from(JSON.stringify({ ...payload, licenses: [{ ...payload.licenses[0], plan: 'advanced' }] })).toString('base64url');
    assert.throws(() => verifyToken(`${h}.${forged}.${s}`, { publicKeyPem, audience: ctx.product.code }), /Firma inválida/);
    assert.throws(() => verifyToken(raw, { publicKeyPem, audience: 'otro-producto' }), /Audiencia/);
    assert.throws(() => verifyToken(raw, { publicKeyPem, audience: ctx.product.code, now: payload.exp + 1 }), /vencido/);
  });
});

describe('Licencias: cambios', () => {
  it('cambiar plan antes del primer cobro actualiza el mismo servicio', async () => {
    const ctx = await setup();
    const license = await activate({ tenantId: ctx.tenantId, clientId: (await newClient()).id, mode: 'paid', priceId: ctx.prices.basic.id });
    const res = await api('post', `/licenses/${license.id}/change-plan`).send({ priceId: ctx.prices.advanced.id });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const changed = res.body.data;
    assert.equal(changed.planCode, 'advanced');
    assert.equal(changed.recurringService.id, license.recurringService.id);
    assert.equal(changed.recurringService.total, '300000.00');
    assert.equal(changed.events[0].event, 'plan_changed');
    assert.equal(changed.events[0].details.billingFrom, day);
    assert.equal((await api('post', `/licenses/${license.id}/change-plan`).send({ priceId: ctx.prices.advanced.id })).status, 409);
  });

  it('cambiar plan con períodos ya cobrados: el servicio viejo termina antes del próximo período y empieza uno nuevo', async () => {
    const ctx = await setup();
    const license = await activate({ tenantId: ctx.tenantId, clientId: (await newClient()).id, mode: 'paid', priceId: ctx.prices.basic.id });
    // Como si ya se hubiera generado el cobro del primer mes.
    const next = addMonths(day, 1);
    await RecurringService.update({ nextPeriodIndex: 1, nextBillingDate: next }, { where: { id: license.recurringService.id } });

    const changed = (await api('post', `/licenses/${license.id}/change-plan`).send({ priceId: ctx.prices.advanced.id })).body.data;
    assert.notEqual(changed.recurringService.id, license.recurringService.id);
    assert.deepEqual([changed.recurringService.startDate, changed.recurringService.total], [next, '300000.00']);
    const old = await RecurringService.findByPk(license.recurringService.id);
    assert.deepEqual([old.endDate, old.nextBillingDate, old.subtotal], [addDays(next, -1), null, '100000.00']);
    assert.equal(changed.events[0].details.billingFrom, next);
  });

  it('una prueba cambia de plan sin precio y se suscribe a un plan pago', async () => {
    const ctx = await setup();
    const license = await activate({ tenantId: ctx.tenantId, clientId: (await newClient()).id, mode: 'trial', planCode: 'basic' });
    assert.equal((await api('post', `/licenses/${license.id}/change-plan`).send({})).status, 422);
    const trial = (await api('post', `/licenses/${license.id}/change-plan`).send({ planCode: 'advanced' })).body.data;
    assert.equal(trial.planCode, 'advanced');
    const paid = await api('post', `/licenses/${license.id}/subscribe`).send({ priceId: ctx.prices.basic.id });
    assert.equal(paid.status, 200, JSON.stringify(paid.body));
    assert.deepEqual([paid.body.data.status, paid.body.data.isTrial, paid.body.data.planCode, paid.body.data.trialEndsOn], ['active', false, 'basic', null]);
    assert.ok(paid.body.data.contract);
    assert.deepEqual(paid.body.data.events.map((e) => e.event), ['subscribed', 'plan_changed', 'trial_started']);
    assert.equal((await api('post', `/licenses/${license.id}/subscribe`).send({ priceId: ctx.prices.basic.id })).status, 409);
  });

  it('suspender y reactivar: el producto ve el cambio; los cobros siguen', async () => {
    const ctx = await setup();
    const license = await activate({ tenantId: ctx.tenantId, clientId: (await newClient()).id, mode: 'paid', priceId: ctx.prices.basic.id });
    assert.equal((await api('post', `/licenses/${license.id}/suspend`).send({})).status, 422);
    const suspended = (await api('post', `/licenses/${license.id}/suspend`).send({ reason: 'Uso indebido' })).body.data;
    assert.deepEqual([suspended.status, suspended.suspendedReason, suspended.statusSource], ['suspended', 'Uso indebido', 'manual']);
    assert.equal((await licensesToken(ctx)).licenses[0].status, 'suspended');
    assert.equal((await RecurringService.findByPk(license.recurringService.id)).status, 'active');
    assert.equal((await api('post', `/licenses/${license.id}/suspend`).send({ reason: 'Otra vez' })).status, 409);

    const back = (await api('post', `/licenses/${license.id}/reactivate`).send({})).body.data;
    assert.deepEqual([back.status, back.suspendedReason], ['active', null]);
    assert.equal((await licensesToken(ctx)).licenses[0].status, 'active');
  });

  it('una prueba vencida se informa suspendida y no se reactiva sin suscribirla', async () => {
    const ctx = await setup();
    const license = await activate({ tenantId: ctx.tenantId, clientId: (await newClient()).id, mode: 'trial', planCode: 'basic', trialEndsOn: addDays(day, 1) });
    await License.update({ trialEndsOn: addDays(day, -1), startsOn: addDays(day, -15) }, { where: { id: license.id } });
    const listed = (await api('get', `/licenses?installationId=${ctx.installation.id}`)).body.data[0];
    assert.deepEqual([listed.status, listed.effectiveStatus], ['trial', 'suspended']);
    assert.equal((await licensesToken(ctx)).licenses[0].status, 'suspended');
    await api('post', `/licenses/${license.id}/suspend`).send({ reason: 'Prueba vencida' });
    assert.equal((await api('post', `/licenses/${license.id}/reactivate`).send({})).status, 409);
  });

  it('cancelar termina el servicio recurrente; el tenant puede recibir otra licencia y el token muestra la vigente', async () => {
    const ctx = await setup();
    const license = await activate({ tenantId: ctx.tenantId, clientId: (await newClient()).id, mode: 'paid', priceId: ctx.prices.basic.id });
    const cancelled = (await api('post', `/licenses/${license.id}/cancel`).send({ reason: 'El cliente no renovó' })).body.data;
    assert.deepEqual([cancelled.status, cancelled.cancelledOn, cancelled.validUntil], ['cancelled', day, day]);
    const service = await RecurringService.findByPk(license.recurringService.id);
    assert.deepEqual([service.status, service.endedOn], ['ended', day]);
    assert.equal((await licensesToken(ctx)).licenses[0].status, 'cancelled');
    assert.equal((await api('post', `/licenses/${license.id}/cancel`).send({ reason: 'Otra vez' })).status, 409);
    assert.equal((await api('get', `/licenses?installationId=${ctx.installation.id}`)).body.data.length, 0);
    assert.equal((await api('get', `/licenses?installationId=${ctx.installation.id}&status=all`)).body.data.length, 1);

    await activate({ tenantId: ctx.tenantId, mode: 'trial', planCode: 'basic' });
    const token = await licensesToken(ctx);
    assert.deepEqual(token.licenses.map((l) => [l.tenantRef, l.status]), [['default', 'trial']]);
    const log = await AuditLog.findOne({ where: { entityType: 'license', entityId: license.id, action: 'license.cancelled' } });
    assert.ok(log);
  });
});
