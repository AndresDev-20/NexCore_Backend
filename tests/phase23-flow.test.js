'use strict';

/**
 * Fase 23, tarea 23.5 — recorrido completo de Productos y licencias, con las
 * APIs reales de cada módulo y un producto falso que habla con NexCore como
 * lo haría NexPOS:
 *
 * manifiesto del producto → precios → heartbeat → prueba (Comercial) →
 * webhook firmado → el producto pide su licencia y la verifica → suscripción
 * con inicio hace 40 días → Finanzas genera y emite los cobros recurrentes →
 * revisión: pago vencido (past_due, gracia) → Finanzas registra el pago →
 * revisión: al día (active) → historial, avisos internos y webhooks entregados.
 */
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
  Category,
  Client,
  Contract,
  FinancialAccount,
  PaymentMethod,
  Payment,
  PaymentAllocation,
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
const { addDays, addMonths } = require('../src/utils/dates');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const trackedUsers = [];
const tokens = {};
const users = {};
let nexoon;
let day;
let account;
let method;
let incomeCategory;
const state = {};

/* ---------- Producto falso: valida la firma de cada webhook ---------- */
const product = { webhooks: [], invalidSignatures: 0, secret: null };
let server;

async function loginAs(roleSlug, key) {
  const entry = await createTestUser({ role: roleSlug });
  trackedUsers.push(entry);
  users[key] = entry.user;
  const res = await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password });
  tokens[key] = res.body.data.accessToken;
}

const api = (method, path, who) => request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);
const asProduct = (method, path) => request(app)[method](`/api/v1/integrations${path}`).set('Authorization', `Bearer ${state.credentials.installationId}.${state.credentials.installationSecret}`);

/** Lo que hace el producto al recibir un webhook o al renovar: pedir y verificar sus licencias. */
async function productFetchesLicenses() {
  const res = await asProduct('get', '/licenses');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return verifyToken(res.body.data.token, { publicKeyPem: state.credentials.env.NEXCORE_LICENSE_PUBLIC_KEY, audience: state.code }).licenses;
}

async function deliverWebhooks() {
  const before = product.webhooks.length;
  await webhooks.processPending();
  return product.webhooks.slice(before);
}

before(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const timestamp = req.headers['x-nexcore-timestamp'];
      const expected = `sha256=${createHmac('sha256', product.secret).update(`${timestamp}.${body}`).digest('hex')}`;
      const fresh = Math.abs(Date.now() / 1000 - Number(timestamp)) <= 300;
      if (req.headers['x-nexcore-signature'] !== expected || !fresh) {
        product.invalidSignatures += 1;
        return res.writeHead(401).end();
      }
      product.webhooks.push(JSON.parse(body));
      return res.writeHead(202).end();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  day = await today(nexoon.id);
  incomeCategory = await Category.findOne({ where: { companyId: nexoon.id, type: 'income', isActive: true } });
  method = await PaymentMethod.findOne({ where: { companyId: nexoon.id, isActive: true } });
  account = await FinancialAccount.create({ companyId: nexoon.id, name: `Banco F23 ${randomUUID().slice(0, 4)}`, type: 'bank', currencyCode: 'COP', openingBalance: '0', openingDate: '2026-01-01' });
  await loginAs('admin', 'admin'); // productos e instalaciones
  await loginAs('sales', 'sales'); // licencias
  await loginAs('finance', 'finance'); // cobros y pagos
  state.client = await Client.create({ companyId: nexoon.id, type: 'company', name: `Clínica Sol ${randomUUID().slice(0, 4)}`, status: 'client' });
});

after(async () => {
  server.close();
  const productRow = await Product.findOne({ where: { companyId: nexoon.id, code: state.code ?? '' } });
  if (productRow) {
    const licenses = await License.findAll({ where: { productId: productRow.id }, attributes: ['id'] });
    const licenseIds = licenses.map((l) => l.id);
    const installations = await ProductInstallation.findAll({ where: { productId: productRow.id }, attributes: ['id'] });
    const installationIds = installations.map((i) => i.id);
    await LicenseWebhookDelivery.destroy({ where: { installationId: installationIds } });
    await LicenseEvent.destroy({ where: { licenseId: licenseIds } });
    await Notification.destroy({ where: { linkType: 'license', linkId: licenseIds } });
    await RecurringService.update({ licenseId: null }, { where: { licenseId: licenseIds } });
    await License.destroy({ where: { id: licenseIds } });
    await ProductTenant.destroy({ where: { installationId: installationIds } });
    await ProductInstallation.destroy({ where: { id: installationIds } });
    await ProductPlan.destroy({ where: { productId: productRow.id } });
    await productRow.update({ currentManifestId: null });
    await ProductManifest.destroy({ where: { productId: productRow.id } });
    await productRow.destroy();
  }
  await PaymentAllocation.destroy({ where: { companyId: nexoon.id, paymentId: (await Payment.findAll({ where: { clientId: state.client.id }, attributes: ['id'] })).map((p) => p.id) } });
  await Payment.destroy({ where: { clientId: state.client.id } });
  await Receivable.destroy({ where: { clientId: state.client.id } });
  const contracts = await Contract.findAll({ where: { clientId: state.client.id }, attributes: ['id'] });
  await RecurringService.destroy({ where: { contractId: contracts.map((c) => c.id) } });
  await Contract.destroy({ where: { clientId: state.client.id } });
  await account.destroy();
  await state.client.destroy({ force: true });
  await AuditLog.destroy({ where: { companyId: nexoon.id, entityType: ['product', 'product_plan', 'product_installation', 'license', 'contract', 'recurring_service', 'receivable', 'payment'] } });
  await removeTestUsers(trackedUsers);
  await sequelize.close();
});

describe('Fase 23 — recorrido completo con un producto', () => {
  it('del manifiesto del producto al pago que pone la licencia al día', async () => {
    // 1. Nexoon registra el producto y su instalación (staging local, apunta al producto falso).
    state.code = `nexpos-${randomUUID().slice(0, 6)}`;
    const created = await api('post', '/products', 'admin').send({ code: state.code, name: 'NexPOS' });
    assert.equal(created.status, 201);
    state.productId = created.body.data.id;
    const inst = await api('post', '/installations', 'admin').send({
      productId: state.productId,
      name: 'POS Clínica Sol',
      baseUrl: `http://127.0.0.1:${server.address().port}`,
      tenancy: 'single',
      environment: 'staging',
    });
    assert.equal(inst.status, 201, JSON.stringify(inst.body));
    state.credentials = inst.body.data.credentials;
    state.installation = inst.body.data.installation;
    product.secret = state.credentials.installationSecret;

    // 2. El producto arranca: envía su manifiesto y su primer heartbeat.
    const manifest = {
      manifestVersion: 1,
      productCode: state.code,
      productName: 'NexPOS',
      productVersion: '2.4.1',
      trialDays: 14,
      features: [
        { key: 'sales.basic', name: 'Ventas' },
        { key: 'reports.export', name: 'Exportar reportes' },
      ],
      limits: [{ key: 'max_users', name: 'Usuarios', unit: 'usuarios' }],
      plans: {
        basic: { name: 'Básico', features: ['sales.basic'], limits: { max_users: 2 } },
        intermediate: { name: 'Intermedio', features: ['sales.basic', 'reports.export'], limits: { max_users: 5 } },
      },
      usageMetrics: ['users'],
    };
    assert.equal((await asProduct('put', '/manifest').send(manifest)).status, 200);
    assert.equal((await asProduct('post', '/heartbeat').send({ productVersion: '2.4.1', environment: 'staging', tenants: [{ tenantRef: 'default', usage: { users: 3 } }] })).status, 204);
    assert.deepEqual(await productFetchesLicenses(), [], 'sin licencia todavía');

    // 3. Nexoon pone precio a los planes del manifiesto.
    const price = async (planCode, subtotal) => {
      const res = await api('post', `/products/${state.productId}/prices`, 'admin').send({ planCode, billingCycle: 'monthly', currencyCode: 'COP', subtotal, taxAmount: '0', categoryId: incomeCategory.id });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body.data;
    };
    const basicPrice = await price('basic', '120000');
    await price('intermediate', '200000');

    // 4. Comercial le da una prueba del plan Intermedio al cliente.
    const tenantId = (await api('get', `/installations/${state.installation.id}`, 'admin')).body.data.tenants[0].id;
    const trial = await api('post', '/licenses', 'sales').send({ tenantId, clientId: state.client.id, mode: 'trial', planCode: 'intermediate' });
    assert.equal(trial.status, 201, JSON.stringify(trial.body));
    state.licenseId = trial.body.data.id;
    assert.deepEqual((await deliverWebhooks()).map((w) => [w.event, w.tenantRef]), [['license.updated', 'default']]);
    let licenses = await productFetchesLicenses();
    assert.deepEqual([licenses[0].plan, licenses[0].status, licenses[0].features, licenses[0].limits], ['intermediate', 'trial', ['sales.basic', 'reports.export'], { max_users: 5 }]);

    // 5. El cliente contrata el Básico desde hace 40 días (contrato y servicio recurrente automáticos).
    const paid = await api('post', `/licenses/${state.licenseId}/subscribe`, 'sales').send({ priceId: basicPrice.id, startDate: addDays(day, -40) });
    assert.equal(paid.status, 200, JSON.stringify(paid.body));
    const serviceId = paid.body.data.recurringService.id;
    await deliverWebhooks();
    licenses = await productFetchesLicenses();
    assert.deepEqual([licenses[0].plan, licenses[0].status, licenses[0].limits], ['basic', 'active', { max_users: 2 }]);

    // 6. Finanzas genera y emite los cobros del servicio (dos períodos ya iniciados).
    const generated = await api('post', '/recurring-charges/generate', 'finance').send({});
    assert.equal(generated.status, 200, JSON.stringify(generated.body));
    const drafts = await Receivable.findAll({ where: { recurringServiceId: serviceId }, order: [['periodStart', 'ASC']] });
    assert.deepEqual(drafts.map((d) => [d.periodStart, d.status, d.total]), [[addDays(day, -40), 'draft', '120000.00'], [addMonths(addDays(day, -40), 1), 'draft', '120000.00']]);
    for (const doc of drafts) assert.equal((await api('post', `/receivables/${doc.id}/issue`, 'finance').send({})).status, 200);
    const first = await Receivable.findByPk(drafts[0].id);
    assert.ok(first.dueDate < day, 'el primer cobro ya está vencido');

    // 7. La revisión lo detecta: pago vencido, en gracia; el producto se entera.
    assert.equal((await api('post', '/licenses/evaluate', 'sales').send({})).body.data.pastDue, 1);
    let detail = (await api('get', `/licenses/${state.licenseId}`, 'finance')).body.data;
    assert.deepEqual([detail.status, detail.graceUntil], ['past_due', addDays(first.dueDate, 10)]);
    assert.equal((await deliverWebhooks()).length, 1);
    licenses = await productFetchesLicenses();
    assert.deepEqual([licenses[0].status, licenses[0].graceUntil], ['past_due', addDays(first.dueDate, 10)]);

    // 8. Finanzas registra y confirma el pago del cobro vencido.
    const payment = await api('post', '/payments', 'finance').send({
      direction: 'incoming',
      clientId: state.client.id,
      financialAccountId: account.id,
      paymentMethodId: method.id,
      amount: '120000',
      allocations: [{ documentId: first.id, amount: '120000' }],
    });
    assert.equal(payment.status, 201, JSON.stringify(payment.body));
    assert.equal((await api('post', `/payments/${payment.body.data.id}/confirm`, 'finance').send({})).status, 200);

    // 9. La revisión la pone al día; el producto vuelve a funcionar normal.
    assert.equal((await api('post', '/licenses/evaluate', 'sales').send({})).body.data.recovered, 1);
    detail = (await api('get', `/licenses/${state.licenseId}`, 'finance')).body.data;
    assert.deepEqual([detail.status, detail.graceUntil, detail.statusSource], ['active', null, 'auto']);
    assert.equal((await deliverWebhooks()).length, 1);
    assert.equal((await productFetchesLicenses())[0].status, 'active');

    // 10. Todo quedó registrado.
    assert.deepEqual(detail.events.map((e) => e.event), ['recovered', 'past_due', 'subscribed', 'trial_started']);
    assert.deepEqual(detail.usage.values, { users: 3 });
    for (const type of ['license.past_due', 'license.recovered']) {
      assert.ok(await Notification.findOne({ where: { userId: users.sales.id, linkId: state.licenseId, type } }), `aviso ${type} a Comercial`);
    }
    assert.equal(await Notification.count({ where: { userId: users.finance.id, linkType: 'license' } }), 0, 'Finanzas no gestiona licencias');
    const deliveries = (await api('get', `/installations/${state.installation.id}/webhooks`, 'admin')).body.data;
    assert.ok(deliveries.length >= 4);
    assert.ok(deliveries.every((d) => d.status === 'delivered'));
    assert.equal(product.invalidSignatures, 0);
    const audits = await AuditLog.findAll({ where: { entityType: 'license', entityId: state.licenseId }, attributes: ['action'], order: [['createdAt', 'ASC'], ['seq', 'ASC']] });
    assert.deepEqual(audits.map((a) => a.action), ['license.activated', 'license.subscribed', 'license.auto_past_due', 'license.auto_active']);
  });
});

describe('Fase 23 — listas para el formulario de licencias', () => {
  it('GET /lookups/licenses: productos con planes y precios, instalaciones con tenants, clientes y contratos abiertos', async () => {
    const res = await api('get', '/lookups/licenses', 'sales');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const data = res.body.data;
    const productEntry = data.products.find((p) => p.id === state.productId);
    assert.deepEqual(productEntry.plans, [{ code: 'basic', name: 'Básico' }, { code: 'intermediate', name: 'Intermedio' }]);
    assert.equal(productEntry.trialDays, 14);
    assert.deepEqual(productEntry.prices.map((p) => [p.planCode, p.billingCycle, p.currencyCode, p.total]), [['basic', 'monthly', 'COP', '120000.00'], ['intermediate', 'monthly', 'COP', '200000.00']]);
    const installation = data.installations.find((i) => i.id === state.installation.id);
    assert.deepEqual(installation.tenants.map((t) => [t.tenantRef, t.clientName, t.hasOpenLicense]), [['default', state.client.name, true]]);
    assert.ok(data.clients.some((c) => c.id === state.client.id));
    assert.ok(data.contracts.some((c) => c.clientId === state.client.id));
    assert.equal((await api('get', '/lookups/licenses', 'finance')).status, 403, 'exige licenses.manage');
  });
});
