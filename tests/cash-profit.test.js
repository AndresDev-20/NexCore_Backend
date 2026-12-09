'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

/**
 * Utilidad en base a lo cobrado y lo pagado (Fase 32, tarea 32.2): sin IVA
 * (también con reteIVA), a la tasa del pago, con saldos a favor, retenciones,
 * pagos anulados y costos compartidos en partes iguales entre compradores.
 */
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const {
  sequelize, AuditLog, Category, Client, Company, FinancialAccount, Payable, Payment, PaymentAllocation, Project, ProjectSale, Receivable, Vendor,
} = require('../src/api/models');
const { addDecimal } = require('../src/utils/decimal');
const { todayIn, addDays } = require('../src/utils/dates');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const tracked = [];
const tokens = {};
const created = { clients: [], vendors: [], projects: [], accounts: [] };
let nexoon;
let today;
let income;
let expense;
let cop;
let usd;

const api = (method, url, who = 'super') => request(app)[method](`/api/v1${url}`).set('Authorization', `Bearer ${tokens[who]}`);
const unique = () => randomUUID().slice(0, 6);

async function ok(res, status = 200) {
  assert.equal(res.status, status, JSON.stringify(res.body));
  return res.body.data;
}
async function issued(path, body, issueBody = {}) {
  const draft = await ok(await api('post', path).send({ concept: 'Prueba utilidad', ...body }), 201);
  return ok(await api('post', `${path}/${draft.id}/issue`).send(issueBody));
}
async function payment(body) {
  // Registrar y confirmar en un paso (con la tasa escrita si la cuenta está en otra moneda).
  return ok(await api('post', '/payments').send({ financialAccountId: cop.id, ...body, confirm: true }), 201);
}
async function newClient(name = 'Cliente') {
  const client = await Client.create({ companyId: nexoon.id, type: 'person', name: `${name} ${unique()}`, status: 'client' });
  created.clients.push(client.id);
  return client;
}
async function newProject() {
  const project = await Project.create({ companyId: nexoon.id, code: `U-${unique()}`, name: `Utilidad ${unique()}`, category: 'other', currencyCode: 'COP' });
  created.projects.push(project.id);
  return project;
}
async function sale(project, client, agreedPrice = '0') {
  return ProjectSale.create({ companyId: nexoon.id, code: `VEN-U${unique()}`, projectId: project.id, clientId: client.id, saleDate: '2025-01-01', currencyCode: 'COP', agreedPrice });
}
const projectCard = (id) => api('get', `/finance/projects/${id}/summary`).then((r) => r.body.data);

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  today = todayIn(nexoon.timezone);
  const entry = await createTestUser({ role: 'superadmin' });
  tracked.push(entry);
  tokens.super = (await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password })).body.data.accessToken;
  income = await Category.findOne({ where: { companyId: nexoon.id, type: 'income', isActive: true } });
  expense = await Category.findOne({ where: { companyId: nexoon.id, type: 'expense', isActive: true } });
  cop = await FinancialAccount.create({ companyId: nexoon.id, name: `Banco utilidad ${unique()}`, type: 'bank', currencyCode: 'COP', openingDate: '2026-01-01' });
  usd = await FinancialAccount.create({ companyId: nexoon.id, name: `USD utilidad ${unique()}`, type: 'digital_wallet', currencyCode: 'USD', openingDate: '2026-01-01' });
  created.accounts.push(cop.id, usd.id);
});

after(async () => {
  const payments = await Payment.findAll({ where: { financialAccountId: created.accounts }, attributes: ['id'] });
  const paymentIds = payments.map((p) => p.id);
  await PaymentAllocation.destroy({ where: { paymentId: paymentIds } });
  await Payment.destroy({ where: { id: paymentIds, kind: 'reversal' } });
  await Payment.destroy({ where: { id: paymentIds } });
  const receivables = await Receivable.findAll({ where: { clientId: created.clients }, attributes: ['id'] });
  const payables = await Payable.findAll({ where: { vendorId: created.vendors }, attributes: ['id'] });
  await AuditLog.destroy({ where: { entityId: [...paymentIds, ...receivables.map((r) => r.id), ...payables.map((p) => p.id)] } });
  await Receivable.destroy({ where: { id: receivables.map((r) => r.id) } });
  await Payable.destroy({ where: { id: payables.map((p) => p.id) } });
  await ProjectSale.destroy({ where: { projectId: created.projects } });
  await Project.destroy({ where: { id: created.projects } });
  await FinancialAccount.destroy({ where: { id: created.accounts } });
  await Client.destroy({ where: { id: created.clients } });
  await Vendor.destroy({ where: { id: created.vendors } });
  await removeTestUsers(tracked);
  await sequelize.close();
});

describe('Lo cobrado sin IVA', () => {
  it('una cuenta saldada aporta exactamente su subtotal, también con reteIVA y retención en la fuente', async () => {
    const client = await newClient();
    const project = await newProject();
    await sale(project, client);
    // 1.000.000 + IVA 190.000. El cliente retiene reteIVA 28.500 y retefuente 40.000; paga 1.121.500.
    const doc = await issued('/receivables', { clientId: client.id, projectId: project.id, categoryId: income.id, subtotal: '1000000', taxAmount: '190000' });
    await payment({
      direction: 'incoming', clientId: client.id, amount: '1121500',
      allocations: [
        { documentId: doc.id, amount: '1121500' },
        { documentId: doc.id, kind: 'withholding', withholdingType: 'vat', amount: '28500' },
        { documentId: doc.id, kind: 'withholding', withholdingType: 'income_tax', amount: '40000' },
      ],
    });
    const card = await projectCard(project.id);
    assert.equal(card.invoiced.subtotal, '1000000.00');
    assert.equal(card.collected, '1000000.00');
  });

  it('en otra moneda cuenta a la tasa del pago, no a la de la factura', async () => {
    const client = await newClient();
    const project = await newProject();
    await sale(project, client);
    const doc = await issued('/receivables', { clientId: client.id, projectId: project.id, categoryId: income.id, subtotal: '100', currencyCode: 'USD' }, { exchangeRate: '4000' });
    await payment({ direction: 'incoming', clientId: client.id, financialAccountId: usd.id, amount: '100', exchangeRate: '4200', allocations: [{ documentId: doc.id, amount: '100' }] });
    const card = await projectCard(project.id);
    assert.equal(card.invoiced.subtotal, '400000.00');
    assert.equal(card.collected, '420000.00');
  });

  it('el saldo a favor cuenta como cobrado del cliente; el de un proyecto, solo lo aplicado a sus cuentas', async () => {
    const client = await newClient();
    const project = await newProject();
    await sale(project, client);
    const doc = await issued('/receivables', { clientId: client.id, projectId: project.id, categoryId: income.id, subtotal: '300000', taxAmount: '0' });
    await payment({ direction: 'incoming', clientId: client.id, amount: '500000', allocations: [{ documentId: doc.id, amount: '300000' }] });
    assert.equal((await projectCard(project.id)).collected, '300000.00');
    const report = await ok(await api('get', `/reports/client-profitability?dateFrom=${today}&dateTo=${today}&clientId=${client.id}`));
    assert.equal(report.rows[0].collected, '500000.00');
  });

  it('anular un pago resta lo cobrado en la fecha de la anulación, no en la del pago', async () => {
    const client = await newClient();
    const project = await newProject();
    await sale(project, client);
    const doc = await issued('/receivables', { clientId: client.id, projectId: project.id, categoryId: income.id, subtotal: '200000', taxAmount: '0', issueDate: '2026-03-01', dueDate: '2026-03-31' });
    const paid = await payment({ direction: 'incoming', clientId: client.id, amount: '200000', paymentDate: '2026-03-10', allocations: [{ documentId: doc.id, amount: '200000' }] });
    const march = `?projectId=${project.id}&dateFrom=2026-03-01&dateTo=2026-03-31`;
    const before = (await ok(await api('get', `/reports/project-profitability${march}`))).rows[0];
    assert.equal(before.collected, '200000.00');

    await ok(await api('post', `/payments/${paid.id}/void`).send({ reason: 'Consignación rechazada' }));
    const afterVoid = (await ok(await api('get', `/reports/project-profitability${march}`))).rows[0];
    assert.equal(afterVoid.collected, '200000.00', 'marzo no cambia');
    const now = (await ok(await api('get', `/reports/project-profitability?projectId=${project.id}&dateFrom=${today}&dateTo=${today}`))).rows[0];
    assert.equal(now.collected, '-200000.00', 'se resta hoy');
    assert.equal((await projectCard(project.id)).collected, '0.00', 'en total, nada cobrado');
  });
});

describe('Lo pagado y los costos compartidos', () => {
  it('lo pagado sin IVA; los costos de un proyecto se reparten en partes iguales entre sus compradores (también un regalo)', async () => {
    const vendor = await Vendor.create({ companyId: nexoon.id, name: `Proveedor ${unique()}` });
    created.vendors.push(vendor.id);
    const project = await newProject();
    const buyers = [await newClient('A'), await newClient('B'), await newClient('C')];
    await sale(project, buyers[0], '1000000');
    await sale(project, buyers[1], '500000');
    await sale(project, buyers[2], '0'); // regalo
    // Costo de 100.000 + IVA 19.000, pagado hoy.
    const bill = await issued('/payables', { vendorId: vendor.id, projectId: project.id, categoryId: expense.id, subtotal: '100000', taxAmount: '19000' });
    await payment({ direction: 'outgoing', vendorId: vendor.id, amount: '119000', allocations: [{ documentId: bill.id, amount: '119000' }] });

    const card = await projectCard(project.id);
    assert.deepEqual(card.paidCosts, { direct: '100000.00', servers: '0.00' });
    assert.equal(card.margin, '-100000.00');

    const report = await ok(await api('get', `/reports/client-profitability?dateFrom=${today}&dateTo=${today}`));
    const rows = buyers.map((b) => report.rows.find((r) => r.id === b.id));
    assert.ok(rows.every(Boolean), 'los tres compradores aparecen');
    assert.deepEqual(rows.map((r) => r.totalCosts).sort(), ['33333.33', '33333.33', '33333.34']);
    assert.equal(rows.reduce((acc, r) => addDecimal(acc, r.totalCosts), '0.00'), '100000.00', 'sin perder centavos');
    assert.ok(rows.every((r) => r.projects === 1));
  });
});
