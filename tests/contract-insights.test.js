'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const { sequelize, Company, CompanySequence, Category, Client, Contract, RecurringService, Receivable, AuditLog } = require('../src/api/models');
const { addDays, addMonths } = require('../src/utils/dates');
const { today } = require('../src/services/finance-document.helpers');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const trackedUsers = [];
const tokens = {};
const createdClients = [];
let nexoon;
let day;
let income;

async function loginAs(roleSlug, key) {
  const entry = await createTestUser({ role: roleSlug });
  trackedUsers.push(entry);
  const res = await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password });
  tokens[key] = res.body.data.accessToken;
}

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  day = await today(nexoon.id);
  income = await Category.findOne({ where: { companyId: nexoon.id, type: 'income', isActive: true } });
  await loginAs('admin', 'admin');
  await loginAs('sales', 'sales'); // contratos sin finance.read
  await loginAs('developer', 'dev'); // sin contratos
});

after(async () => {
  const contracts = await Contract.findAll({ where: { clientId: createdClients }, attributes: ['id'], raw: true });
  const services = await RecurringService.findAll({ where: { contractId: contracts.map((c) => c.id) }, attributes: ['id'], raw: true });
  await Receivable.destroy({ where: { recurringServiceId: services.map((s) => s.id) } });
  await RecurringService.destroy({ where: { id: services.map((s) => s.id) } });
  await Contract.destroy({ where: { id: contracts.map((c) => c.id) } });
  await Client.destroy({ where: { id: createdClients }, force: true });
  await CompanySequence.destroy({ where: { companyId: nexoon.id, name: ['contract', 'receivable'] } });
  await AuditLog.destroy({ where: { companyId: nexoon.id, entityType: ['contract', 'recurring_service', 'receivable'] } });
  await removeTestUsers(trackedUsers);
  await sequelize.close();
});

const api = (method, path, who = 'admin') =>
  request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);

async function contract(extra = {}, { activate = true } = {}) {
  const client = await Client.create({ companyId: nexoon.id, type: 'company', name: `Cliente ${randomUUID().slice(0, 6)}`, status: 'client' });
  createdClients.push(client.id);
  const res = await api('post', '/contracts').send({ clientId: client.id, title: `Contrato ${randomUUID().slice(0, 4)}`, type: 'maintenance', startDate: '2026-01-01', ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  if (activate) assert.equal((await api('post', `/contracts/${res.body.data.id}/status`).send({ status: 'active' })).status, 200);
  return res.body.data;
}

describe('Contratos: resumen, renovaciones y listas', () => {
  it('el resumen suma lo facturado de sus cobros (sin borradores), los borradores pendientes y el MRR del contrato', async () => {
    const c = await contract();
    const service = (
      await api('post', `/contracts/${c.id}/services`).send({
        categoryId: income.id, name: 'Mantenimiento', subtotal: '100000', taxAmount: '19000', currencyCode: 'COP', billingCycle: 'monthly', startDate: addMonths(day, -2),
      })
    ).body.data;
    await api('post', '/recurring-charges/generate').send({});
    const docs = await Receivable.findAll({ where: { recurringServiceId: service.id }, order: [['periodStart', 'ASC']] });
    assert.equal(docs.length, 3);
    for (const doc of docs.slice(0, 2)) assert.equal((await api('post', `/receivables/${doc.id}/issue`).send({})).status, 200);

    const res = await api('get', `/contracts/${c.id}/summary`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const data = res.body.data;
    assert.equal(data.baseCurrency, 'COP');
    assert.equal(data.invoiced.documents, 2);
    assert.equal(data.invoiced.subtotal, '200000.00');
    assert.equal(data.invoiced.total, '238000.00');
    assert.equal(data.invoiced.paid, '0.00');
    assert.equal(data.invoiced.balance, '238000.00');
    // Vencido: los emitidos cuyo vencimiento ya pasó.
    const issued = await Receivable.findAll({ where: { id: docs.slice(0, 2).map((d) => d.id) } });
    const overdue = issued.filter((d) => d.dueDate < day).length * 119000;
    assert.equal(Number(data.invoiced.overdue), overdue);
    assert.deepEqual(data.drafts, [{ currencyCode: 'COP', documents: 1, total: '119000.00' }]);
    assert.equal(data.services[0].invoiced, '238000.00');
    assert.equal(data.services[0].documents, 2);
    assert.deepEqual(data.mrr, [{ currencyCode: 'COP', mrr: '100000.00' }]);

    assert.equal((await api('get', `/contracts/${c.id}/summary`, 'sales')).status, 403, 'exige finance.read');
  });

  it('renovaciones: fin o fecha de aviso dentro del horizonte, incluido lo vencido, ordenadas por la próxima fecha', async () => {
    const ending = await contract({ endDate: addDays(day, 20), noticeDays: 30 }); // aviso ya pasó → cuenta el fin
    const notice = await contract({ endDate: addDays(day, 90), noticeDays: 60 }); // aviso en 30 días
    const far = await contract({ endDate: addDays(day, 200) });
    const expired = await contract({ startDate: '2026-01-01', endDate: addDays(day, -5) });
    const draft = await contract({ endDate: addDays(day, 10) }, { activate: false });

    const res = await api('get', '/contracts/renewals?days=60', 'sales');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const mine = res.body.data.items.filter((i) => [ending.id, notice.id, far.id, expired.id, draft.id].includes(i.id));
    assert.deepEqual(mine.map((i) => i.id), [expired.id, ending.id, notice.id]);
    assert.deepEqual(
      mine.map((i) => [i.nextEvent, i.nextDate]),
      [['end', addDays(day, -5)], ['end', addDays(day, 20)], ['notice', addDays(day, 30)]]
    );
    assert.equal(mine[0].isOverdue, true);
    assert.equal(mine[1].daysToNotice, -10);
    assert.equal((await api('get', '/contracts/renewals?days=999')).status, 422);
    assert.equal((await api('get', '/contracts/renewals', 'dev')).status, 403);
  });

  it('las listas para formularios de contratos no exigen permisos de Finanzas', async () => {
    const res = await api('get', '/lookups/contracts', 'sales');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const data = res.body.data;
    assert.equal(data.baseCurrency, 'COP');
    assert.ok(data.currencies.some((c) => c.code === 'COP'));
    assert.ok(data.users.length > 0);
    assert.ok(data.clients.length > 0);
    assert.ok(Array.isArray(data.projects));
    assert.ok(data.incomeCategories.length > 0);
    assert.deepEqual(Object.keys(data.clients[0]).sort(), ['id', 'isArchived', 'name', 'tradeName']);
    assert.equal((await api('get', '/lookups/contracts', 'dev')).status, 403);
  });
});
