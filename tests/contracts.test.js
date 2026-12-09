'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const { sequelize, Company, CompanySequence, Client, Project, Contract, AuditLog } = require('../src/api/models');
const { addDays } = require('../src/utils/dates');
const { today } = require('../src/services/finance-document.helpers');
const { createTestUser, removeTestUsers } = require('./helpers/users');
const { sellProject, removeSales } = require('./helpers/sales');

const trackedUsers = [];
const tokens = {};
const users = {};
const otherCompanies = [];
const created = { clients: [], projects: [] };
let nexoon;
let day;

async function loginAs(roleSlug, key) {
  const entry = await createTestUser({ role: roleSlug });
  trackedUsers.push(entry);
  users[key] = entry.user;
  const res = await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password });
  tokens[key] = res.body.data.accessToken;
}

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  day = await today(nexoon.id);
  await loginAs('admin', 'admin'); // todo contracts.*
  await loginAs('sales', 'sales'); // crea y edita, no cancela
  await loginAs('project_manager', 'pm'); // solo lectura
  await loginAs('developer', 'dev'); // sin contratos
});

after(async () => {
  const companyIds = [nexoon.id, ...otherCompanies.map((c) => c.id)];
  await Contract.destroy({ where: { companyId: companyIds, clientId: created.clients } });
  await Contract.destroy({ where: { companyId: otherCompanies.map((c) => c.id) } });
  await removeSales({ projectId: created.projects });
  await Project.destroy({ where: { id: created.projects } });
  await Client.destroy({ where: { id: created.clients }, force: true });
  await CompanySequence.destroy({ where: { companyId: nexoon.id, name: 'contract' } });
  await AuditLog.destroy({ where: { companyId: nexoon.id, entityType: 'contract' } });
  await removeTestUsers(trackedUsers);
  await Company.destroy({ where: { id: otherCompanies.map((c) => c.id) } });
  await sequelize.close();
});

const api = (method, path, who = 'admin') =>
  request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);

const unique = () => randomUUID().slice(0, 8);
async function newClient(extra = {}) {
  const client = await Client.create({ companyId: nexoon.id, type: 'company', name: `Cliente ${unique()}`, status: 'client', ...extra });
  created.clients.push(client.id);
  return client;
}
/** Fase 32: `clientId` = el cliente que compró el proyecto (se registra la venta). */
async function newProject({ clientId, ...extra } = {}) {
  const project = await Project.create({ companyId: nexoon.id, code: `T-${unique()}`, name: 'Proyecto', category: 'other', currencyCode: 'COP', ...extra });
  created.projects.push(project.id);
  if (clientId) await sellProject(project, clientId);
  return project;
}

async function newContract(extra = {}, who = 'admin') {
  const clientId = extra.clientId ?? (await newClient()).id;
  const res = await api('post', '/contracts', who).send({ clientId, title: 'Mantenimiento mensual', type: 'maintenance', ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}

describe('Contratos', () => {
  it('crea un borrador con código CTR, cliente, proyecto del mismo cliente, responsable y valor pactado', async () => {
    const client = await newClient();
    const project = await newProject({ clientId: client.id });
    const res = await api('post', '/contracts', 'sales').send({
      clientId: client.id,
      projectId: project.id,
      ownerUserId: users.sales.id,
      title: '  Soporte   y mantenimiento 2026 ',
      type: 'support',
      signedOn: '2026-01-10',
      startDate: '2026-02-01',
      endDate: '2027-01-31',
      autoRenew: true,
      renewalMonths: 12,
      noticeDays: 30,
      contractValue: 12000000,
      currencyCode: 'cop',
      terms: 'Atención en horario hábil. Tiempo de respuesta de 8 horas.',
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const contract = res.body.data;
    assert.match(contract.code, /^CTR-\d{4,}$/);
    assert.equal(contract.status, 'draft');
    assert.equal(contract.title, 'Soporte y mantenimiento 2026');
    assert.equal(contract.client.id, client.id);
    assert.equal(contract.project.id, project.id);
    assert.equal(contract.owner.id, users.sales.id);
    assert.equal(contract.contractValue, '12000000.00');
    assert.equal(contract.currencyCode, 'COP');
    assert.equal(contract.noticeDate, '2027-01-01');
    assert.equal(contract.daysToEnd, null, 'un borrador no cuenta días');

    const second = await newContract();
    assert.notEqual(second.code, contract.code);
    assert.ok(await AuditLog.findOne({ where: { entityType: 'contract', entityId: contract.id, action: 'contract.created' } }));
  });

  it('valida cliente, proyecto, valor, fechas, renovación y permisos', async () => {
    const client = await newClient();
    const otherClient = await newClient();
    const foreignProject = await newProject({ clientId: otherClient.id });
    const internal = await newProject();
    const base = { clientId: client.id, title: 'Contrato', type: 'other' };

    const cases = [
      [{ ...base, projectId: foreignProject.id }, 'projectId'],
      [{ ...base, projectId: internal.id }, 'projectId'],
      [{ ...base, contractValue: '100' }, 'currencyCode'],
      [{ ...base, startDate: '2026-05-01', endDate: '2026-04-01' }, 'endDate'],
      [{ ...base, autoRenew: true }, 'endDate'],
      [{ ...base, autoRenew: true, endDate: '2026-12-31' }, 'renewalMonths'],
      [{ ...base, renewalMonths: 61 }, 'renewalMonths'],
      [{ ...base, ownerUserId: randomUUID() }, 'ownerUserId'],
      [{ ...base, type: 'retainer' }, 'type'],
    ];
    for (const [body, field] of cases) {
      const res = await api('post', '/contracts').send(body);
      assert.equal(res.status, 422, `${field}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.error.details[0].field, field);
    }
    const archived = await newClient({ archivedAt: new Date() });
    assert.equal((await api('post', '/contracts').send({ ...base, clientId: archived.id })).status, 422);

    assert.equal((await api('post', '/contracts', 'pm').send(base)).status, 403);
    assert.equal((await api('get', '/contracts', 'dev')).status, 403);
    assert.equal((await api('get', '/contracts', 'pm')).status, 200);
  });

  it('activa, suspende, reanuda y termina con fechas; los finales no cambian y solo se editan las notas', async () => {
    const contract = await newContract({ endDate: addDays(day, 20), noticeDays: 30 });

    // Sin inicio no se activa.
    const noStart = await api('post', `/contracts/${contract.id}/status`).send({ status: 'active' });
    assert.equal(noStart.status, 422);
    assert.equal(noStart.body.error.details[0].field, 'startDate');
    await api('patch', `/contracts/${contract.id}`).send({ startDate: addDays(day, -100) });

    const active = await api('post', `/contracts/${contract.id}/status`, 'sales').send({ status: 'active' });
    assert.equal(active.status, 200, JSON.stringify(active.body));
    assert.equal(active.body.data.daysToEnd, 20);
    assert.equal(active.body.data.daysToNotice, -10, 'el plazo de aviso ya pasó');

    // Activo: el cliente no cambia (409); el resto sí.
    const changeClient = await api('patch', `/contracts/${contract.id}`).send({ clientId: (await newClient()).id });
    assert.equal(changeClient.status, 409);
    assert.equal((await api('patch', `/contracts/${contract.id}`).send({ title: 'Mantenimiento renovado' })).status, 200);

    assert.equal((await api('post', `/contracts/${contract.id}/status`).send({ status: 'suspended' })).body.data.status, 'suspended');
    assert.equal((await api('post', `/contracts/${contract.id}/status`).send({ status: 'active' })).body.data.status, 'active');
    assert.equal((await api('post', `/contracts/${contract.id}/status`).send({ status: 'active' })).status, 409, 'ya está activo');

    const tooEarly = await api('post', `/contracts/${contract.id}/status`).send({ status: 'ended', date: addDays(day, -200) });
    assert.equal(tooEarly.status, 422);
    const ended = await api('post', `/contracts/${contract.id}/status`).send({ status: 'ended' });
    assert.equal(ended.status, 200);
    assert.equal(ended.body.data.endedOn, day);
    assert.equal(ended.body.data.daysToEnd, null);

    assert.equal((await api('post', `/contracts/${contract.id}/status`).send({ status: 'active' })).status, 409);
    assert.equal((await api('patch', `/contracts/${contract.id}`).send({ title: 'Otro' })).status, 409);
    assert.equal((await api('patch', `/contracts/${contract.id}`).send({ notes: 'Cerrado sin novedades' })).status, 200);

    const actions = (await AuditLog.findAll({ where: { entityType: 'contract', entityId: contract.id }, order: [['seq', 'ASC']] })).map((a) => a.action);
    assert.deepEqual(actions, [
      'contract.created', 'contract.updated', 'contract.activated', 'contract.updated', 'contract.suspended', 'contract.resumed', 'contract.ended', 'contract.updated',
    ]);
  });

  it('cancelar exige motivo y contracts.delete; lista filtra y oculta los cerrados por defecto; aislado por empresa', async () => {
    const client = await newClient();
    const contract = await newContract({ clientId: client.id, title: `Hosting ${unique()}`, type: 'hosting' });
    assert.equal((await api('post', `/contracts/${contract.id}/status`, 'sales').send({ status: 'cancelled', reason: 'El cliente desistió' })).status, 403);
    assert.equal((await api('post', `/contracts/${contract.id}/status`).send({ status: 'cancelled' })).status, 422);
    const cancelled = await api('post', `/contracts/${contract.id}/status`).send({ status: 'cancelled', reason: 'El cliente desistió', date: '2026-03-01' });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.data.cancelledOn, '2026-03-01');
    assert.equal(cancelled.body.data.cancellationReason, 'El cliente desistió');

    const open = await newContract({ clientId: client.id, type: 'hosting' });
    const byClient = await api('get', `/contracts?clientId=${client.id}&limit=50`);
    assert.deepEqual(byClient.body.data.map((c) => c.id), [open.id]);
    const all = await api('get', `/contracts?clientId=${client.id}&includeClosed=true&limit=50`);
    assert.equal(all.body.data.length, 2);
    const search = await api('get', `/contracts?search=${encodeURIComponent(contract.title)}&status=cancelled`);
    assert.deepEqual(search.body.data.map((c) => c.id), [contract.id]);
    assert.equal((await api('get', '/contracts?type=hosting&limit=100')).body.data.every((c) => c.type === 'hosting'), true);

    const company = await Company.create({ name: 'Ajena', slug: `ajena-${unique()}` });
    otherCompanies.push(company);
    const foreignClient = await Client.create({ companyId: company.id, type: 'company', name: 'Ajeno', status: 'client' });
    created.clients.push(foreignClient.id);
    const foreign = await Contract.create({ companyId: company.id, code: 'CTR-9999', clientId: foreignClient.id, title: 'Ajeno', type: 'other' });
    assert.equal((await api('get', `/contracts/${foreign.id}`)).status, 404);
    assert.equal((await api('patch', `/contracts/${foreign.id}`).send({ notes: 'x' })).status, 404);
    assert.equal((await api('post', '/contracts').send({ clientId: foreignClient.id, title: 'Cruce', type: 'other' })).status, 422);
  });
});
