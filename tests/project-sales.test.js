'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

/**
 * Ventas de proyectos (Fase 32, tarea 32.1): un proyecto con precio de lista
 * fijo se vende a varios clientes, cada uno con su precio acordado (descuento
 * o regalo), su plan de pagos (cuotas = cuentas por cobrar emitidas) y su
 * contrato de mensualidad (mensual, anual o cada 2 años).
 */
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const {
  sequelize, AuditLog, Category, Client, Company, Contract, Project, ProjectSale, Receivable, RecurringService,
} = require('../src/api/models');
const { todayIn, addDays } = require('../src/utils/dates');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const tracked = [];
const tokens = {};
const created = { clients: [], projects: [] };
let nexoon;
let today;
let income;
let project;
let carlos;
let armando;
let primo;

async function loginAs(role, key) {
  const entry = await createTestUser({ role });
  tracked.push(entry);
  tokens[key] = (await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password })).body.data.accessToken;
}
const api = (method, url, who = 'super') => request(app)[method](`/api/v1${url}`).set('Authorization', `Bearer ${tokens[who]}`);
const unique = () => randomUUID().slice(0, 6);

async function newClient(name) {
  const client = await Client.create({ companyId: nexoon.id, name: `${name} ${unique()}`, type: 'person', status: 'client' });
  created.clients.push(client.id);
  return client;
}

async function newProject(extra = {}) {
  const res = await api('post', '/projects').send({ name: `NexSuite ${unique()}`, category: 'business_system', developmentPrice: '2500000', currencyCode: 'COP', ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  created.projects.push(res.body.data.id);
  return res.body.data;
}

const plan = (...amounts) => amounts.map((amount, index) => ({ amount, dueDate: addDays(today, index * 30) }));

async function sell(body, who = 'super') {
  return api('post', '/project-sales', who).send({ projectId: project.id, categoryId: income.id, ...body });
}

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  today = todayIn(nexoon.timezone);
  await loginAs('superadmin', 'super');
  await loginAs('finance', 'fin');
  await loginAs('admin', 'admin');
  await loginAs('project_manager', 'pm');
  await loginAs('developer', 'dev');
  income = await Category.findOne({ where: { companyId: nexoon.id, type: 'income', isActive: true } });
  project = await newProject();
  carlos = await newClient('Carlos');
  armando = await newClient('Armando');
  primo = await newClient('Primo');
});

after(async () => {
  const sales = await ProjectSale.findAll({ where: { projectId: created.projects }, attributes: ['id', 'contractId'] });
  const saleIds = sales.map((s) => s.id);
  const contractIds = (await Contract.findAll({ where: { projectId: created.projects }, attributes: ['id'] })).map((c) => c.id);
  const receivableIds = (await Receivable.findAll({ where: { projectId: created.projects }, attributes: ['id'] })).map((r) => r.id);
  await AuditLog.destroy({ where: { entityId: [...saleIds, ...contractIds, ...receivableIds, ...created.projects] } });
  const { Payment, PaymentAllocation, FinancialAccount } = require('../src/api/models');
  await PaymentAllocation.destroy({ where: { paymentId: created.payments ?? [] } });
  await Payment.destroy({ where: { id: created.payments ?? [] } });
  await FinancialAccount.destroy({ where: { id: created.accounts ?? [] } });
  await Receivable.destroy({ where: { id: receivableIds } });
  await ProjectSale.destroy({ where: { id: saleIds } });
  await RecurringService.destroy({ where: { contractId: contractIds } });
  await Contract.destroy({ where: { id: contractIds } });
  await sequelize.query('DELETE FROM project_status_history WHERE project_id IN (:ids)', { replacements: { ids: created.projects } });
  await Project.destroy({ where: { id: created.projects } });
  await Client.destroy({ where: { id: created.clients } });
  await removeTestUsers(tracked);
  await sequelize.close();
});

describe('Vender un proyecto a varios clientes', () => {
  it('con descuento, plan de 3 cuotas y mensualidad: cuotas emitidas y contrato activo', async () => {
    const res = await sell({
      clientId: carlos.id,
      agreedPrice: '1500000',
      startDate: today,
      estimatedDeliveryDate: addDays(today, 45),
      installments: plan('500000', '500000', '500000'),
      recurring: { name: 'Hosting y mantenimiento', amount: '150000', billingCycle: 'monthly', startDate: addDays(today, 30) },
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const sale = res.body.data;
    assert.match(sale.code, /^VEN-\d{4,}$/);
    assert.equal(sale.status, 'in_progress');
    assert.equal(sale.listPrice, '2500000.00');
    assert.equal(sale.agreedPrice, '1500000.00');
    assert.deepEqual(sale.discount, { amount: '1000000.00', percent: '40.00' });
    assert.equal(sale.isGift, false);
    assert.equal(sale.payments.installments, 3);
    assert.equal(sale.payments.scheduled, '1500000.00');
    assert.equal(sale.payments.paid, '0.00');
    assert.equal(sale.payments.unscheduled, '0.00');
    assert.equal(sale.payments.nextDueDate, today);
    assert.equal(sale.contract.status, 'active');

    const detail = (await api('get', `/project-sales/${sale.id}`)).body.data;
    assert.deepEqual(detail.installments.map((i) => i.status), ['issued', 'issued', 'issued']);
    assert.ok(detail.installments.every((i) => /^CXC-/.test(i.code)));
    assert.match(detail.installments[1].concept, /cuota 2 de 3/);
    assert.equal(detail.recurringServices.length, 1);
    assert.equal(detail.recurringServices[0].billingCycle, 'monthly');
    assert.equal(detail.recurringServices[0].nextBillingDate, addDays(today, 30));

    // La cuenta por cobrar sabe de qué venta es.
    const receivable = (await api('get', `/receivables/${detail.installments[0].id}`)).body.data;
    assert.equal(receivable.projectSale.code, sale.code);
    assert.equal(receivable.client.id, carlos.id);

    // El proyecto conserva su precio de lista.
    const after = (await api('get', `/projects/${project.id}`)).body.data;
    assert.equal(after.developmentPrice, '2500000.00');
    assert.deepEqual(after.clients.map((c) => c.id), [carlos.id]);
    assert.ok(await AuditLog.findOne({ where: { entityId: sale.id, action: 'project_sale.created' } }));
  });

  it('el mismo proyecto a otro cliente a precio completo, en un solo pago', async () => {
    const res = await sell({ clientId: armando.id, agreedPrice: '2500000', installments: plan('2500000') });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.deepEqual(res.body.data.discount, { amount: '0.00', percent: null });
    const detail = (await api('get', `/project-sales/${res.body.data.id}`)).body.data;
    assert.match(detail.installments[0].concept, /pago único/);

    const proj = (await api('get', `/projects/${project.id}`)).body.data;
    assert.equal(proj.clients.length, 2);
    const lookups = (await api('get', '/lookups/finance')).body.data;
    const row = lookups.projects.find((p) => p.id === project.id);
    assert.deepEqual([...row.clientIds].sort(), [armando.id, carlos.id].sort());
    const filtered = (await api('get', `/projects?clientId=${armando.id}`)).body.data.map((p) => p.id);
    assert.ok(filtered.includes(project.id));
  });

  it('regalo (precio 0) con anualidad cada 2 años: sin cuotas', async () => {
    const res = await sell({
      clientId: primo.id,
      agreedPrice: '0',
      categoryId: null,
      recurring: { name: 'Hosting', amount: '300000', billingCycle: 'biennial', startDate: addDays(today, 730), categoryId: income.id },
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.data.isGift, true);
    assert.equal(res.body.data.payments.installments, 0);
    assert.deepEqual(res.body.data.discount, { amount: '2500000.00', percent: '100.00' });
    const detail = (await api('get', `/project-sales/${res.body.data.id}`)).body.data;
    assert.equal(detail.recurringServices[0].billingCycle, 'biennial');
    assert.equal(detail.recurringServices[0].nextBillingDate, addDays(today, 730));
  });

  it('valida precio, cuotas, fechas, proyecto archivado y categoría', async () => {
    const mismatch = await sell({ clientId: carlos.id, agreedPrice: '1000000', installments: plan('400000', '500000') });
    assert.equal(mismatch.status, 422);
    assert.match(JSON.stringify(mismatch.body), /deben coincidir/);
    assert.equal((await sell({ clientId: carlos.id, agreedPrice: '0', installments: plan('1') })).status, 422);
    assert.equal((await sell({ clientId: carlos.id, agreedPrice: '1000000' })).status, 422, 'sin plan de pagos');
    assert.equal((await sell({ clientId: carlos.id, agreedPrice: '100', categoryId: null, installments: plan('100') })).status, 422, 'sin categoría');
    const early = await sell({ clientId: carlos.id, agreedPrice: '100', saleDate: today, installments: [{ amount: '100', dueDate: addDays(today, -1) }] });
    assert.equal(early.status, 422);
    const archived = await newProject();
    await Project.update({ archivedAt: new Date() }, { where: { id: archived.id } });
    assert.equal((await api('post', '/project-sales').send({ projectId: archived.id, clientId: carlos.id, agreedPrice: '0' })).status, 422);
  });

  it('permisos: ver con projects.financial; vender con projects.sell; la mensualidad exige contracts.create', async () => {
    assert.equal((await api('get', '/project-sales', 'dev')).status, 403);
    assert.equal((await api('get', '/project-sales', 'pm')).status, 403);
    assert.equal((await api('get', `/project-sales?projectId=${project.id}`, 'fin')).status, 200);
    assert.equal((await sell({ clientId: carlos.id, agreedPrice: '0' }, 'pm')).status, 403);
    const withRecurring = await sell(
      { clientId: carlos.id, agreedPrice: '0', recurring: { name: 'Hosting', amount: '1000', billingCycle: 'annual', startDate: today } },
      'fin'
    );
    assert.equal(withRecurring.status, 403, 'Finanzas no crea contratos');
    assert.equal((await sell({ clientId: carlos.id, agreedPrice: '0' }, 'fin')).status, 201, 'Finanzas sí registra la venta');
  });
});

describe('Reglas con cuentas por cobrar y contratos', () => {
  it('una cuenta por cobrar o un contrato del proyecto exigen que el cliente lo haya comprado', async () => {
    const stranger = await newClient('Sin compra');
    const base = { projectId: project.id, categoryId: income.id, concept: 'Ajuste', subtotal: '1000' };
    const denied = await api('post', '/receivables').send({ ...base, clientId: stranger.id });
    assert.equal(denied.status, 422);
    assert.match(JSON.stringify(denied.body), /no ha comprado el proyecto/);
    assert.equal((await api('post', '/receivables').send({ ...base, clientId: carlos.id })).status, 201);

    const contract = { projectId: project.id, title: 'Soporte', type: 'support' };
    assert.equal((await api('post', '/contracts').send({ ...contract, clientId: stranger.id })).status, 422);
    assert.equal((await api('post', '/contracts').send({ ...contract, clientId: armando.id })).status, 201);
  });
});

describe('Entregar, programar cuotas y cancelar', () => {
  it('entregar: una vez, sin fecha futura', async () => {
    const sale = (await sell({ clientId: carlos.id, agreedPrice: '0' })).body.data;
    assert.equal((await api('post', `/project-sales/${sale.id}/deliver`).send({ actualDeliveryDate: addDays(today, 2) })).status, 422);
    const done = await api('post', `/project-sales/${sale.id}/deliver`).send({});
    assert.equal(done.status, 200);
    assert.equal(done.body.data.status, 'delivered');
    assert.equal(done.body.data.actualDeliveryDate, today);
    assert.equal((await api('post', `/project-sales/${sale.id}/deliver`).send({})).status, 409);
  });

  it('programar cuotas: no pasa del precio acordado', async () => {
    const sale = (await sell({ clientId: armando.id, agreedPrice: '900000', installments: plan('300000', '600000') })).body.data;
    const detail = (await api('get', `/project-sales/${sale.id}`)).body.data;
    // Reprogramar: se anula la segunda cuota y quedan 600.000 sin programar.
    await api('post', `/receivables/${detail.installments[1].id}/void`).send({ reason: 'Se reprograma en dos cuotas' });
    const pending = (await api('get', `/project-sales/${sale.id}`)).body.data;
    assert.equal(pending.payments.unscheduled, '600000.00');
    assert.equal((await api('post', `/project-sales/${sale.id}/installments`).send({ installments: plan('400000', '400000') })).status, 422);
    const ok = await api('post', `/project-sales/${sale.id}/installments`).send({ installments: plan('300000', '300000') });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.data.payments.unscheduled, '0.00');
    assert.equal(ok.body.data.payments.installments, 3);
  });

  it('cancelar: anula lo pendiente, conserva lo pagado; abono parcial lo impide; exige finance.void', async () => {
    const sale = (await sell({
      clientId: carlos.id,
      agreedPrice: '600000',
      installments: plan('200000', '200000', '200000'),
      recurring: { name: 'Mantenimiento', amount: '50000', billingCycle: 'annual', startDate: today },
    })).body.data;
    const [first, second] = (await api('get', `/project-sales/${sale.id}`)).body.data.installments;

    await Receivable.update({ amountPaid: '200000.00', status: 'paid' }, { where: { id: first.id } });
    await Receivable.update({ amountPaid: '50000.00', status: 'partially_paid' }, { where: { id: second.id } });
    const blocked = await api('post', `/project-sales/${sale.id}/cancel`).send({ reason: 'El cliente desistió' });
    assert.equal(blocked.status, 409);
    await Receivable.update({ amountPaid: '0', status: 'issued' }, { where: { id: second.id } });

    assert.equal((await api('post', `/project-sales/${sale.id}/cancel`, 'admin').send({ reason: 'El cliente desistió' })).status, 403);
    const res = await api('post', `/project-sales/${sale.id}/cancel`).send({ reason: 'El cliente desistió' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.status, 'cancelled');
    assert.equal(res.body.data.warnings[0].code, 'CONTRACT_OPEN');
    const statuses = (await api('get', `/project-sales/${sale.id}`)).body.data.installments.map((i) => i.status);
    assert.deepEqual(statuses, ['paid', 'void', 'void']);
    assert.equal((await api('post', `/project-sales/${sale.id}/cancel`).send({ reason: 'Otra vez' })).status, 409);
    assert.ok(await AuditLog.findOne({ where: { entityId: sale.id, action: 'project_sale.cancelled' } }));
  });

  it('lo cobrado de la venta (sin IVA, moneda base) sube cuando el cliente paga una cuota (Fase 32, 32.2)', async () => {
    const sale = (await sell({ clientId: armando.id, agreedPrice: '400000', installments: plan('100000', '300000') })).body.data;
    assert.equal(sale.payments.collectedBase, '0.00');
    const [first] = (await api('get', `/project-sales/${sale.id}`)).body.data.installments;
    const account = await require('../src/api/models').FinancialAccount.create({ companyId: nexoon.id, name: `Banco ventas ${unique()}`, type: 'bank', currencyCode: 'COP', openingDate: '2026-01-01' });
    const paid = await api('post', '/payments').send({
      direction: 'incoming', clientId: armando.id, financialAccountId: account.id, amount: '100000', confirm: true, allocations: [{ documentId: first.id, amount: '100000' }],
    });
    assert.equal(paid.status, 201, JSON.stringify(paid.body));
    created.payments = [paid.body.data.id];
    created.accounts = [account.id];
    const after = (await api('get', `/project-sales/${sale.id}`)).body.data;
    assert.equal(after.payments.collectedBase, '100000.00');
    assert.equal(after.payments.paid, '100000.00');
    assert.equal(after.payments.balance, '300000.00');
  });

  it('listado con filtros y búsqueda', async () => {
    const res = await api('get', `/project-sales?projectId=${project.id}&clientId=${carlos.id}&status=in_progress`);
    assert.equal(res.status, 200);
    assert.ok(res.body.data.length >= 1);
    assert.ok(res.body.data.every((s) => s.client.id === carlos.id && s.status === 'in_progress'));
    const search = await api('get', `/project-sales?search=${encodeURIComponent(armando.name)}`);
    assert.ok(search.body.data.length >= 1 && search.body.data.every((s) => s.client.id === armando.id));
  });
});
