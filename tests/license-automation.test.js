'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createHmac, randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const {
  sequelize,
  Company,
  CompanySetting,
  Category,
  Client,
  Contract,
  Receivable,
  RecurringService,
  Product,
  ProductManifest,
  ProductPlan,
  ProductInstallation,
  ProductTenant,
  License,
  LicenseEvent,
  LicenseWebhookDelivery,
  Notification,
  AuditLog,
} = require('../src/api/models');
const webhooks = require('../src/services/license-webhook.service');
const { verifyToken } = require('../src/services/license-signing.service');
const { today } = require('../src/services/finance-document.helpers');
const { addDays, addMonths, formatDateOnly } = require('../src/utils/dates');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const trackedUsers = [];
const tokens = {};
const users = {};
const created = { clients: [] };
let nexoon;
let day;
let incomeCategory;
let publicKeyPem;

/* ---------- Producto falso que recibe los webhooks ---------- */
const received = [];
let respondWith = 202;
let receiver;
let receiverUrl;

async function loginAs(roleSlug, key) {
  const entry = await createTestUser({ role: roleSlug });
  trackedUsers.push(entry);
  users[key] = entry.user;
  const res = await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password });
  tokens[key] = res.body.data.accessToken;
}

const api = (method, path, who = 'admin') => request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);
const asProduct = (method, path, creds) => request(app)[method](`/api/v1/integrations${path}`).set('Authorization', `Bearer ${creds.installationId}.${creds.installationSecret}`);
const unique = () => randomUUID().slice(0, 8);

before(async () => {
  receiver = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      received.push({ path: req.url, headers: req.headers, body });
      res.writeHead(respondWith).end();
    });
  });
  await new Promise((resolve) => receiver.listen(0, '127.0.0.1', resolve));
  receiverUrl = `http://127.0.0.1:${receiver.address().port}`;

  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  day = await today(nexoon.id);
  incomeCategory = await Category.findOne({ where: { companyId: nexoon.id, type: 'income', isActive: true } });
  await loginAs('admin', 'admin');
  await loginAs('finance', 'finance');
  await loginAs('superadmin', 'owner'); // Preferencias exige company.update
  publicKeyPem = (await api('get', '/licenses/public-key')).body.data.publicKeyPem;
});

after(async () => {
  receiver.close();
  await CompanySetting.update({ licenseGraceDays: 10 }, { where: { companyId: nexoon.id } });
  const products = await Product.findAll({ where: { companyId: nexoon.id }, attributes: ['id'] });
  const productIds = products.map((p) => p.id);
  const licenses = await License.findAll({ where: { productId: productIds }, attributes: ['id'] });
  const licenseIds = licenses.map((l) => l.id);
  await LicenseWebhookDelivery.destroy({ where: { licenseId: licenseIds } });
  await LicenseEvent.destroy({ where: { licenseId: licenseIds } });
  await Notification.destroy({ where: { linkType: 'license', linkId: licenseIds } });
  await Receivable.destroy({ where: { clientId: created.clients } });
  await RecurringService.update({ licenseId: null }, { where: { licenseId: licenseIds } });
  await License.destroy({ where: { id: licenseIds } });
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
  await AuditLog.destroy({ where: { companyId: nexoon.id, entityType: ['product', 'product_plan', 'product_installation', 'license', 'contract', 'recurring_service', 'company_settings'] } });
  await removeTestUsers(trackedUsers);
  await sequelize.close();
});

async function newClient() {
  const client = await Client.create({ companyId: nexoon.id, type: 'company', name: `Cliente ${unique()}`, status: 'client' });
  created.clients.push(client.id);
  return client;
}

/** Producto con precios Básico y Avanzado, e instalación (staging, http local) que apunta al receptor. */
async function setup() {
  const code = `nex${unique()}`;
  const product = (await api('post', '/products').send({ code, name: 'NexCita' })).body.data;
  const manifest = {
    manifestVersion: 1,
    productCode: code,
    productName: 'NexCita',
    productVersion: '1.0.0',
    trialDays: 7,
    features: [{ key: 'agenda.basic', name: 'Agenda' }],
    limits: [],
    plans: { basic: { name: 'Básico', features: ['agenda.basic'], limits: {} }, advanced: { name: 'Avanzado', features: ['*'], limits: {} } },
  };
  await api('post', `/products/${product.id}/manifests`).send({ manifest });
  const price = async (planCode, subtotal) =>
    (await api('post', `/products/${product.id}/prices`).send({ planCode, billingCycle: 'monthly', currencyCode: 'COP', subtotal, categoryId: incomeCategory.id })).body.data;
  const prices = { basic: await price('basic', '80000'), advanced: await price('advanced', '200000') };
  const res = await api('post', '/installations').send({ productId: product.id, name: `Cita ${unique()}`, baseUrl: receiverUrl, tenancy: 'single', environment: 'staging' });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const { installation, credentials } = res.body.data;
  const client = await newClient();
  return { product, prices, installation, credentials, client, tenantId: installation.tenants[0].id };
}

async function paidLicense(ctx, extra = {}) {
  const res = await api('post', '/licenses').send({ tenantId: ctx.tenantId, clientId: ctx.client.id, mode: 'paid', priceId: ctx.prices.basic.id, startDate: addDays(day, -40), ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}

/** Cuenta por cobrar EMITIDA de un servicio (como la que genera el cobro recurrente). */
async function issuedCharge(license, { dueDate, serviceId = license.recurringService.id, status = 'issued' }) {
  const issueDate = addDays(dueDate, -30);
  return Receivable.create({
    companyId: nexoon.id,
    code: status === 'draft' ? null : `T-${unique()}`,
    clientId: license.client.id,
    categoryId: incomeCategory.id,
    concept: 'Mensualidad',
    issueDate,
    dueDate,
    currencyCode: 'COP',
    subtotal: '80000.00',
    taxAmount: '0.00',
    total: '80000.00',
    amountPaid: status === 'paid' ? '80000.00' : '0.00',
    ...(status === 'draft' ? {} : { exchangeRate: '1.000000', totalBase: '80000.00' }),
    status,
    recurringServiceId: serviceId,
    periodStart: issueDate,
    periodEnd: addDays(issueDate, 29),
  });
}

const evaluate = async () => {
  const res = await api('post', '/licenses/evaluate');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.data;
};
const show = async (id) => (await api('get', `/licenses/${id}`)).body.data;
const tokenOf = async (ctx) =>
  verifyToken((await asProduct('get', '/licenses', ctx.credentials)).body.data.token, { publicKeyPem, audience: ctx.product.code }).licenses[0];

describe('Licencias: estados automáticos por pagos', () => {
  it('cobro vencido → past_due con gracia de 10 días; vencida la gracia → suspended; pagado → active', async () => {
    const ctx = await setup();
    const license = await paidLicense(ctx);
    const charge = await issuedCharge(license, { dueDate: addDays(day, -3) });

    const first = await evaluate();
    assert.ok(first.pastDue >= 1);
    let current = await show(license.id);
    assert.deepEqual([current.status, current.statusSource, current.graceUntil], ['past_due', 'auto', addDays(day, 7)]);
    assert.equal(current.events[0].event, 'past_due');
    assert.equal(current.events[0].user, null);
    assert.deepEqual([(await tokenOf(ctx)).status, (await tokenOf(ctx)).graceUntil], ['past_due', addDays(day, 7)]);
    const notice = await Notification.findOne({ where: { userId: users.admin.id, linkType: 'license', linkId: license.id, type: 'license.past_due' } });
    assert.ok(notice, 'avisa a quien tiene licenses.manage');

    await charge.update({ dueDate: addDays(day, -15) });
    await evaluate();
    current = await show(license.id);
    assert.deepEqual([current.status, current.statusSource, current.graceUntil], ['suspended', 'auto', null]);
    assert.match(current.suspendedReason, new RegExp(`${charge.code}.*gracia hasta el ${formatDateOnly(addDays(day, -5))}`));
    assert.equal(current.events[0].event, 'auto_suspended');
    assert.equal((await tokenOf(ctx)).status, 'suspended');

    await charge.update({ status: 'paid', amountPaid: '80000.00' });
    const back = await evaluate();
    assert.ok(back.recovered >= 1);
    current = await show(license.id);
    assert.deepEqual([current.status, current.suspendedReason, current.events[0].event], ['active', null, 'recovered']);
    assert.ok(await Notification.findOne({ where: { userId: users.admin.id, linkId: license.id, type: 'license.recovered' } }));
  });

  it('no cuenta borradores ni cobros por vencer; es idempotente', async () => {
    const ctx = await setup();
    const license = await paidLicense(ctx);
    await issuedCharge(license, { dueDate: addDays(day, -5), status: 'draft' });
    await issuedCharge(license, { dueDate: day });
    await evaluate();
    assert.equal((await show(license.id)).status, 'active');

    await issuedCharge(license, { dueDate: addDays(day, -1) });
    await evaluate();
    const events = await LicenseEvent.count({ where: { licenseId: license.id } });
    await evaluate();
    assert.equal(await LicenseEvent.count({ where: { licenseId: license.id } }), events);
    assert.equal((await show(license.id)).status, 'past_due');
  });

  it('una suspensión manual no la levanta el proceso aunque esté al día', async () => {
    const ctx = await setup();
    const license = await paidLicense(ctx);
    await api('post', `/licenses/${license.id}/suspend`).send({ reason: 'Decisión comercial' });
    await evaluate();
    const current = await show(license.id);
    assert.deepEqual([current.status, current.statusSource, current.suspendedReason], ['suspended', 'manual', 'Decisión comercial']);
  });

  it('los días de gracia salen de Preferencias; los cobros de un plan anterior también cuentan', async () => {
    const ctx = await setup();
    const license = await paidLicense(ctx);
    const old = license.recurringService.id;
    await RecurringService.update({ nextPeriodIndex: 2, nextBillingDate: addMonths(addDays(day, -40), 2) }, { where: { id: old } });
    const changed = (await api('post', `/licenses/${license.id}/change-plan`).send({ priceId: ctx.prices.advanced.id })).body.data;
    assert.notEqual(changed.recurringService.id, old);
    await issuedCharge(license, { dueDate: addDays(day, -2), serviceId: old });

    assert.equal((await api('patch', '/company/settings').send({ licenseGraceDays: 1 })).status, 403);
    const settings = await api('patch', '/company/settings', 'owner').send({ licenseGraceDays: 1 });
    assert.equal(settings.status, 200, JSON.stringify(settings.body));
    assert.equal(settings.body.data.licenseGraceDays, 1);
    assert.equal((await api('patch', '/company/settings', 'owner').send({ licenseGraceDays: 91 })).status, 422);
    await evaluate();
    assert.equal((await show(license.id)).status, 'suspended');
    await api('patch', '/company/settings', 'owner').send({ licenseGraceDays: 10 });
    await evaluate();
    assert.equal((await show(license.id)).status, 'past_due');
  });

  it('una prueba vencida pasa a suspendida; revisar exige licenses.manage', async () => {
    const ctx = await setup();
    const res = await api('post', '/licenses').send({ tenantId: ctx.tenantId, clientId: ctx.client.id, mode: 'trial', planCode: 'basic' });
    await License.update({ trialEndsOn: addDays(day, -1), startsOn: addDays(day, -8) }, { where: { id: res.body.data.id } });
    assert.equal((await api('post', '/licenses/evaluate', 'finance')).status, 403);
    await evaluate();
    const current = await show(res.body.data.id);
    assert.deepEqual([current.status, current.statusSource, current.suspendedReason], ['suspended', 'auto', `La prueba terminó el ${formatDateOnly(addDays(day, -1))}`]);
  });
});

describe('Licencias: webhooks a los productos', () => {
  it('cada cambio crea un aviso firmado con HMAC que el producto puede verificar; los pendientes no se duplican', async () => {
    const ctx = await setup();
    const license = await paidLicense(ctx);
    await api('post', `/licenses/${license.id}/suspend`).send({ reason: 'Prueba de aviso' });
    const pending = await LicenseWebhookDelivery.findAll({ where: { installationId: ctx.installation.id, status: 'pending' } });
    assert.equal(pending.length, 1, 'activar y suspender antes del envío dejan un solo aviso');

    received.length = 0;
    respondWith = 202;
    const totals = await webhooks.processPending();
    assert.ok(totals.delivered >= 1);
    const hit = received.find((r) => JSON.parse(r.body).installationId === ctx.installation.id);
    assert.equal(hit.path, '/api/nexcore/webhook');
    assert.deepEqual(JSON.parse(hit.body), { event: 'license.updated', installationId: ctx.installation.id, tenantRef: 'default' });
    const timestamp = hit.headers['x-nexcore-timestamp'];
    assert.ok(Math.abs(Number(timestamp) - Date.now() / 1000) < 300);
    const expected = `sha256=${createHmac('sha256', ctx.credentials.installationSecret).update(`${timestamp}.${hit.body}`).digest('hex')}`;
    assert.equal(hit.headers['x-nexcore-signature'], expected);

    const list = await api('get', `/installations/${ctx.installation.id}/webhooks`, 'finance');
    assert.equal(list.status, 200);
    assert.deepEqual([list.body.data[0].status, list.body.data[0].attempts, list.body.data[0].lastStatusCode], ['delivered', 1, 202]);
  });

  it('reintenta a 1, 5 y 15 minutos; agotados queda fallido y se puede reintentar a mano', async () => {
    const ctx = await setup();
    await paidLicense(ctx);
    respondWith = 500;
    const delivery = await LicenseWebhookDelivery.findOne({ where: { installationId: ctx.installation.id } });
    let now = new Date();
    const step = async () => {
      await webhooks.processPending({ now });
      await delivery.reload();
    };
    await step();
    assert.deepEqual([delivery.status, delivery.attempts, delivery.lastStatusCode], ['pending', 1, 500]);
    const waits = [];
    for (let i = 0; i < 3; i += 1) {
      waits.push(Math.round((delivery.nextAttemptAt - delivery.lastAttemptAt) / 60000));
      now = new Date(delivery.nextAttemptAt.getTime() + 1000);
      await step();
    }
    assert.deepEqual(waits, [1, 5, 15]);
    assert.deepEqual([delivery.status, delivery.attempts, delivery.nextAttemptAt], ['failed', 4, null]);
    assert.equal(delivery.lastError, 'Respondió 500');

    assert.equal((await api('post', `/installations/${ctx.installation.id}/webhooks/${delivery.id}/retry`, 'finance')).status, 403);
    const retried = await api('post', `/installations/${ctx.installation.id}/webhooks/${delivery.id}/retry`);
    assert.deepEqual([retried.body.data.status, retried.body.data.attempts], ['pending', 0]);
    respondWith = 202;
    await webhooks.processPending();
    await delivery.reload();
    assert.equal(delivery.status, 'delivered');
    assert.equal((await api('post', `/installations/${ctx.installation.id}/webhooks/${delivery.id}/retry`)).status, 409);
  });

  it('un aviso a una instalación revocada se marca fallido sin enviarse; uno sin respuesta registra el error', async () => {
    const ctx = await setup();
    await paidLicense(ctx);
    await api('post', `/installations/${ctx.installation.id}/revoke`).send({ reason: 'Fin' });
    received.length = 0;
    await webhooks.processPending();
    const delivery = await LicenseWebhookDelivery.findOne({ where: { installationId: ctx.installation.id } });
    assert.deepEqual([delivery.status, delivery.lastError], ['failed', 'La instalación está revocada']);
    assert.equal(received.length, 0);

    const dead = await setup();
    await ProductInstallation.update({ baseUrl: 'http://127.0.0.1:65530' }, { where: { id: dead.installation.id } });
    await paidLicense(dead);
    await webhooks.processPending();
    const failedOnce = await LicenseWebhookDelivery.findOne({ where: { installationId: dead.installation.id } });
    assert.deepEqual([failedOnce.status, failedOnce.attempts], ['pending', 1]);
    assert.equal(failedOnce.lastError, 'Rechazó la conexión (ECONNREFUSED)');
  });
});
