'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const {
  sequelize, Company, CompanySequence, Category, Client, Project, Contract, RecurringService, Receivable, AuditLog,
} = require('../src/api/models');
const { addDays, addMonths } = require('../src/utils/dates');
const { today } = require('../src/services/finance-document.helpers');
const { createTestUser, removeTestUsers } = require('./helpers/users');
const { sellProject, removeSales } = require('./helpers/sales');

const trackedUsers = [];
const tokens = {};
const created = { clients: [], projects: [] };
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
  await loginAs('admin', 'admin'); // contratos + finance.create
  await loginAs('project_manager', 'pm'); // contracts.read sin finance.create
});

after(async () => {
  const contracts = await Contract.findAll({ where: { clientId: created.clients }, attributes: ['id'], raw: true });
  const services = await RecurringService.findAll({ where: { contractId: contracts.map((c) => c.id) }, attributes: ['id'], raw: true });
  await Receivable.destroy({ where: { recurringServiceId: services.map((s) => s.id) } });
  await RecurringService.destroy({ where: { id: services.map((s) => s.id) } });
  await Contract.destroy({ where: { id: contracts.map((c) => c.id) } });
  await removeSales({ projectId: created.projects });
  await Project.destroy({ where: { id: created.projects } });
  await Client.destroy({ where: { id: created.clients }, force: true });
  await CompanySequence.destroy({ where: { companyId: nexoon.id, name: ['contract', 'receivable'] } });
  await AuditLog.destroy({ where: { companyId: nexoon.id, entityType: ['contract', 'recurring_service', 'receivable'] } });
  await removeTestUsers(trackedUsers);
  await sequelize.close();
});

const api = (method, path, who = 'admin') =>
  request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);

async function contractWithService(serviceBody = {}, { activate = true, clientExtra = {} } = {}) {
  const client = await Client.create({ companyId: nexoon.id, type: 'company', name: `Cliente ${randomUUID().slice(0, 6)}`, status: 'client', ...clientExtra });
  created.clients.push(client.id);
  const project = await Project.create({ companyId: nexoon.id, code: `T-${randomUUID().slice(0, 6)}`, name: 'Portal', category: 'other', currencyCode: 'COP' });
  created.projects.push(project.id);
  await sellProject(project, client.id);
  const contract = (await api('post', '/contracts').send({ clientId: client.id, projectId: project.id, title: 'Soporte', type: 'support', startDate: '2026-01-01' })).body.data;
  const service = await api('post', `/contracts/${contract.id}/services`).send({
    categoryId: income.id, name: 'Soporte mensual', subtotal: '100000', taxAmount: '19000', currencyCode: 'COP', billingCycle: 'monthly', startDate: addMonths(day, -2), ...serviceBody,
  });
  assert.equal(service.status, 201, JSON.stringify(service.body));
  if (activate) assert.equal((await api('post', `/contracts/${contract.id}/status`).send({ status: 'active' })).status, 200);
  return { client, project, contract, service: service.body.data };
}

const chargesOf = (serviceId) => Receivable.findAll({ where: { recurringServiceId: serviceId }, order: [['periodStart', 'ASC']] });

describe('Cobros recurrentes', () => {
  it('la vista previa muestra los períodos vencidos y la generación los crea en borrador, una sola vez', async () => {
    const { client, project, contract, service } = await contractWithService();
    const s0 = addMonths(day, -2);

    const preview = await api('get', '/recurring-charges/preview', 'pm');
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    const mine = preview.body.data.charges.filter((c) => c.service.id === service.id);
    assert.deepEqual(mine.map((c) => c.periodStart), [s0, addMonths(day, -1), day]);
    assert.equal(mine[0].periodEnd, addDays(addMonths(day, -1), -1));
    assert.equal(mine[0].total, '119000.00');
    assert.equal(mine[0].service.contract.code, contract.code);
    assert.equal(await Receivable.count({ where: { recurringServiceId: service.id } }), 0, 'la vista previa no escribe');

    const gen = await api('post', '/recurring-charges/generate').send({});
    assert.equal(gen.status, 200, JSON.stringify(gen.body));
    const docs = await chargesOf(service.id);
    assert.equal(docs.length, 3);
    for (const doc of docs) {
      assert.equal(doc.status, 'draft');
      assert.equal(doc.clientId, client.id);
      assert.equal(doc.projectId, project.id);
      assert.equal(doc.issueDate, doc.periodStart);
      assert.equal(doc.total, '119000.00');
      assert.match(doc.concept, /^Soporte mensual — /);
    }
    const after = (await api('get', `/recurring-services/${service.id}`)).body.data;
    assert.equal(after.nextPeriodIndex, 3);
    assert.equal(after.nextBillingDate, addMonths(day, 1));

    // Repetir no duplica nada.
    const again = await api('post', '/recurring-charges/generate').send({});
    assert.equal(again.body.data.receivables.filter((r) => r.service.id === service.id).length, 0);
    assert.equal(await Receivable.count({ where: { recurringServiceId: service.id } }), 3);

    // La cuenta por cobrar muestra su origen y se filtra por servicio.
    const listed = await api('get', `/receivables?recurringServiceId=${service.id}&status=draft&limit=50`);
    assert.equal(listed.body.data.length, 3);
    assert.equal(listed.body.data[0].recurringService.contract.code, contract.code);
    assert.ok(listed.body.data[0].periodStart);
    assert.ok(await AuditLog.findOne({ where: { entityType: 'recurring_service', entityId: service.id, action: 'recurring_service.billed' } }));
  });

  it('factura por anticipado hasta 31 días; no cobra pausados, contratos sin activar ni clientes archivados', async () => {
    const { service } = await contractWithService({ startDate: addDays(day, 20) });
    assert.equal((await api('post', '/recurring-charges/generate').send({ until: addDays(day, 40) })).status, 422);
    const ahead = await api('post', '/recurring-charges/generate').send({ until: addDays(day, 25) });
    assert.equal(ahead.status, 200);
    assert.deepEqual((await chargesOf(service.id)).map((d) => d.periodStart), [addDays(day, 20)]);

    const { service: paused } = await contractWithService();
    await api('post', `/recurring-services/${paused.id}/status`).send({ status: 'paused' });
    const { service: inDraft } = await contractWithService({}, { activate: false });
    const { client: archivedClient, service: blocked } = await contractWithService();
    await archivedClient.update({ archivedAt: new Date() });

    const gen = await api('post', '/recurring-charges/generate').send({});
    assert.equal(gen.status, 200);
    assert.equal(await Receivable.count({ where: { recurringServiceId: [paused.id, inDraft.id, blocked.id] } }), 0);
    const skip = gen.body.data.skipped.find((s) => s.service.id === blocked.id);
    assert.match(skip.reason, /archivado/);

    assert.equal((await api('post', '/recurring-charges/generate', 'pm').send({})).status, 403, 'generar exige finance.create');
  });

  it('el borrador conserva cliente y moneda; solo se elimina el del último período (y se vuelve a generar)', async () => {
    const { service } = await contractWithService({ startDate: addMonths(day, -1) });
    await api('post', '/recurring-charges/generate').send({});
    const [first, last] = await chargesOf(service.id);

    const otherClient = await Client.create({ companyId: nexoon.id, type: 'company', name: 'Otro', status: 'client' });
    created.clients.push(otherClient.id);
    assert.equal((await api('patch', `/receivables/${first.id}`).send({ clientId: otherClient.id })).status, 409);
    assert.equal((await api('patch', `/receivables/${first.id}`).send({ currencyCode: 'USD' })).status, 409);
    assert.equal((await api('patch', `/receivables/${first.id}`).send({ subtotal: '90000' })).status, 200);

    assert.equal((await api('delete', `/receivables/${first.id}`)).status, 409, 'no es el último período');
    const removed = await api('delete', `/receivables/${last.id}`);
    assert.ok([200, 204].includes(removed.status), JSON.stringify(removed.body));
    const reopened = (await api('get', `/recurring-services/${service.id}`)).body.data;
    assert.equal(reopened.nextPeriodIndex, 1);
    assert.equal(reopened.nextBillingDate, day);

    await api('post', '/recurring-charges/generate').send({});
    assert.deepEqual((await chargesOf(service.id)).map((d) => d.periodStart), [addMonths(day, -1), day]);
  });

  it('dos generaciones simultáneas no duplican cobros', async () => {
    const { service } = await contractWithService({ startDate: addMonths(day, -3) });
    const [a, b] = await Promise.all([api('post', '/recurring-charges/generate').send({}), api('post', '/recurring-charges/generate').send({})]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal(await Receivable.count({ where: { recurringServiceId: service.id } }), 4);
    assert.equal((await api('get', `/recurring-services/${service.id}`)).body.data.nextPeriodIndex, 4);
  });
});
