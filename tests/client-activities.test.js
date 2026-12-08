'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const {
  sequelize, Company, Client, ClientContact, ClientActivity, Opportunity, AuditLog,
} = require('../src/api/models');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const trackedUsers = [];
const tokens = {};
const users = {};
const otherCompanies = [];
let nexoon;

async function loginAs(roleSlug, key) {
  const entry = await createTestUser({ role: roleSlug });
  trackedUsers.push(entry);
  const res = await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password });
  tokens[key] = res.body.data.accessToken;
  users[key] = entry.user;
}

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  await loginAs('admin', 'admin');
  await loginAs('sales', 'sales'); // leer, crear, editar
  await loginAs('finance', 'finance'); // solo leer
  await loginAs('developer', 'developer'); // sin acceso
});

after(async () => {
  const companyIds = [nexoon.id, ...otherCompanies.map((c) => c.id)];
  await ClientActivity.destroy({ where: { companyId: companyIds } });
  await Opportunity.destroy({ where: { companyId: companyIds } });
  await ClientContact.destroy({ where: { companyId: companyIds } });
  await Client.destroy({ where: { companyId: companyIds } });
  await AuditLog.destroy({ where: { companyId: nexoon.id } });
  await removeTestUsers(trackedUsers);
  await Company.destroy({ where: { id: otherCompanies.map((c) => c.id) } });
  await sequelize.close();
});

const api = (method, path, who = 'admin') =>
  request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);

/** Fecha ISO (UTC) desplazada en horas desde ahora. */
const hoursFromNow = (hours) => new Date(Date.now() + hours * 3_600_000).toISOString();

async function newClient() {
  return (await api('post', '/clients').send({ type: 'company', name: `Cliente ${randomUUID().slice(0, 6)}` })).body.data;
}

const addActivity = (data, who = 'admin') => api('post', '/activities', who).send({ type: 'call', subject: 'Llamada de seguimiento', ...data });

/* ------------------------------------------------------------------ */

describe('Tarea 9.4 — registrar y programar', () => {
  it('sin fecha programada registra algo que ya pasó (realizada ahora) y se audita', async () => {
    const client = await newClient();
    const res = await addActivity({ clientId: client.id, type: 'note', subject: 'Le interesa automatizar facturación' });

    assert.equal(res.status, 201);
    const activity = res.body.data;
    assert.equal(activity.status, 'done');
    assert.ok(activity.completedAt);
    assert.equal(activity.createdBy.id, users.admin.id);
    assert.equal(activity.assignedTo.id, users.admin.id, 'por defecto el responsable es quien la crea');
    assert.ok(await AuditLog.findOne({ where: { action: 'client_activity.created', entityId: activity.id } }));
  });

  it('con fecha programada futura queda pendiente; con fecha pasada, vencida', async () => {
    const client = await newClient();
    const pending = await addActivity({ clientId: client.id, type: 'meeting', subject: 'Demo del producto', scheduledAt: '2099-01-15T15:00:00-05:00' });
    assert.equal(pending.status, 201);
    assert.equal(pending.body.data.status, 'pending');
    assert.equal(pending.body.data.scheduledAt, '2099-01-15T20:00:00.000Z', 'se guarda en UTC');

    const overdue = await addActivity({ clientId: client.id, scheduledAt: hoursFromNow(-3) });
    assert.equal(overdue.body.data.status, 'overdue');
  });

  it('valida tipo, asunto, fechas con zona horaria y notas sin programar', async () => {
    const client = await newClient();
    const cases = [
      { type: 'sms' },
      { subject: 'Hi' },
      { scheduledAt: '2099-01-15' },
      { scheduledAt: '2099-01-15T15:00:00' },
      { completedAt: hoursFromNow(5) },
      { type: 'note', scheduledAt: hoursFromNow(5) },
    ];
    for (const extra of cases) {
      const res = await addActivity({ clientId: client.id, ...extra });
      assert.equal(res.status, 422, `debería rechazar ${JSON.stringify(extra)}`);
    }
  });

  it('la oportunidad y el contacto deben ser del mismo cliente', async () => {
    const client = await newClient();
    const other = await newClient();
    const contact = (await api('post', `/clients/${client.id}/contacts`).send({ fullName: 'Ana' })).body.data;
    const opportunity = (await api('post', '/opportunities').send({ clientId: client.id, title: 'Chatbot' })).body.data;
    const otherContact = (await api('post', `/clients/${other.id}/contacts`).send({ fullName: 'Luis' })).body.data;
    const otherOpportunity = (await api('post', '/opportunities').send({ clientId: other.id, title: 'Web' })).body.data;

    const ok = await addActivity({ clientId: client.id, contactId: contact.id, opportunityId: opportunity.id });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.data.contact.fullName, 'Ana');
    assert.equal(ok.body.data.opportunity.title, 'Chatbot');

    const wrongContact = await addActivity({ clientId: client.id, contactId: otherContact.id });
    assert.equal(wrongContact.status, 422);
    assert.equal(wrongContact.body.error.details[0].field, 'contactId');
    const wrongOpportunity = await addActivity({ clientId: client.id, opportunityId: otherOpportunity.id });
    assert.equal(wrongOpportunity.body.error.details[0].field, 'opportunityId');
  });

  it('el responsable debe ser un usuario activo de la empresa', async () => {
    const client = await newClient();
    const assigned = await addActivity({ clientId: client.id, scheduledAt: hoursFromNow(24), assignedUserId: users.sales.id });
    assert.equal(assigned.body.data.assignedTo.id, users.sales.id);

    const inactive = await createTestUser({ role: 'sales', status: 'inactive' });
    trackedUsers.push(inactive);
    const res = await addActivity({ clientId: client.id, scheduledAt: hoursFromNow(24), assignedUserId: inactive.user.id });
    assert.equal(res.status, 422);
    assert.equal(res.body.error.details[0].field, 'assignedUserId');
  });
});

describe('Tarea 9.4 — completar, editar y eliminar', () => {
  it('completar guarda fecha y resultado; no se completa dos veces ni se reprograma', async () => {
    const client = await newClient();
    const activity = (await addActivity({ clientId: client.id, scheduledAt: hoursFromNow(2) })).body.data;

    const done = await api('post', `/activities/${activity.id}/complete`).send({ outcome: 'Pide cotización formal' });
    assert.equal(done.status, 200);
    assert.equal(done.body.data.status, 'done');
    assert.equal(done.body.data.outcome, 'Pide cotización formal');
    assert.ok(await AuditLog.findOne({ where: { action: 'client_activity.completed', entityId: activity.id } }));

    assert.equal((await api('post', `/activities/${activity.id}/complete`).send({})).status, 409);
    assert.equal((await api('patch', `/activities/${activity.id}`).send({ scheduledAt: hoursFromNow(5) })).status, 409);
    assert.equal((await api('patch', `/activities/${activity.id}`).send({ completedAt: hoursFromNow(-1) })).status, 422, 'completar solo con su acción');
  });

  it('completar con fecha futura se rechaza', async () => {
    const client = await newClient();
    const activity = (await addActivity({ clientId: client.id, scheduledAt: hoursFromNow(2) })).body.data;
    assert.equal((await api('post', `/activities/${activity.id}/complete`).send({ completedAt: hoursFromNow(3) })).status, 422);
  });

  it('reprogramar una pendiente audita solo el cambio; el mismo valor no es un cambio', async () => {
    const client = await newClient();
    const activity = (await addActivity({ clientId: client.id, scheduledAt: '2099-02-01T14:00:00Z' })).body.data;

    const moved = await api('patch', `/activities/${activity.id}`).send({ scheduledAt: '2099-02-03T09:30:00-05:00' });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.data.scheduledAt, '2099-02-03T14:30:00.000Z');

    await api('patch', `/activities/${activity.id}`).send({ scheduledAt: '2099-02-03T14:30:00Z' });
    const logs = await AuditLog.findAll({ where: { action: 'client_activity.updated', entityId: activity.id } });
    assert.equal(logs.length, 1);
    assert.deepEqual(logs[0].newValues, { scheduledAt: '2099-02-03T14:30:00.000Z' });
  });

  it('eliminar conserva los datos en la auditoría; borrar contacto u oportunidad no borra la actividad', async () => {
    const client = await newClient();
    const contact = (await api('post', `/clients/${client.id}/contacts`).send({ fullName: 'Marta' })).body.data;
    const opportunity = (await api('post', '/opportunities').send({ clientId: client.id, title: 'App móvil' })).body.data;
    const kept = (await addActivity({ clientId: client.id, contactId: contact.id, opportunityId: opportunity.id })).body.data;

    await api('delete', `/contacts/${contact.id}`);
    await api('delete', `/opportunities/${opportunity.id}`);
    const still = await api('get', `/activities/${kept.id}`);
    assert.equal(still.status, 200);
    assert.equal(still.body.data.contact, null);
    assert.equal(still.body.data.opportunity, null);

    assert.equal((await api('delete', `/activities/${kept.id}`)).status, 204);
    const log = await AuditLog.findOne({ where: { action: 'client_activity.deleted', entityId: kept.id } });
    assert.equal(log.oldValues.subject, 'Llamada de seguimiento');
  });

  it('con el cliente archivado no se crean ni modifican actividades', async () => {
    const client = await newClient();
    const activity = (await addActivity({ clientId: client.id })).body.data;
    await api('post', `/clients/${client.id}/archive`);

    assert.equal((await addActivity({ clientId: client.id })).status, 409);
    assert.equal((await api('patch', `/activities/${activity.id}`).send({ subject: 'Nuevo asunto' })).status, 409);
    assert.equal((await api('delete', `/activities/${activity.id}`)).status, 409);
    assert.equal((await api('get', `/activities?clientId=${client.id}`)).body.data.length, 1, 'el historial se sigue consultando');
  });
});

describe('Tarea 9.4 — agenda e historial', () => {
  it('filtra por estado y ordena la agenda por fecha más próxima', async () => {
    const client = await newClient();
    const later = (await addActivity({ clientId: client.id, subject: 'Más adelante', scheduledAt: hoursFromNow(48) })).body.data;
    const sooner = (await addActivity({ clientId: client.id, subject: 'Pronto', scheduledAt: hoursFromNow(2) })).body.data;
    const late = (await addActivity({ clientId: client.id, subject: 'Atrasada', scheduledAt: hoursFromNow(-5) })).body.data;
    const done = (await addActivity({ clientId: client.id, subject: 'Hecha' })).body.data;

    const q = `clientId=${client.id}`;
    const pending = await api('get', `/activities?${q}&status=pending`);
    assert.deepEqual(pending.body.data.map((a) => a.id), [sooner.id, later.id]);
    const overdue = await api('get', `/activities?${q}&status=overdue`);
    assert.deepEqual(overdue.body.data.map((a) => a.id), [late.id]);
    const open = await api('get', `/activities?${q}&status=open`);
    assert.deepEqual(open.body.data.map((a) => a.id), [late.id, sooner.id, later.id]);
    const history = await api('get', `/activities?${q}&status=done`);
    assert.deepEqual(history.body.data.map((a) => a.id), [done.id]);
  });

  it('"mis actividades" y rango de fechas', async () => {
    const client = await newClient();
    const mine = (await addActivity({ clientId: client.id, scheduledAt: hoursFromNow(10) }, 'sales')).body.data;
    await addActivity({ clientId: client.id, scheduledAt: hoursFromNow(10) });

    const res = await api('get', `/activities?clientId=${client.id}&assignedTo=me`, 'sales');
    assert.deepEqual(res.body.data.map((a) => a.id), [mine.id]);

    const range = await api('get', `/activities?clientId=${client.id}&from=${encodeURIComponent(hoursFromNow(5))}&to=${encodeURIComponent(hoursFromNow(15))}`);
    assert.equal(range.body.data.length, 2);
    const outside = await api('get', `/activities?clientId=${client.id}&from=${encodeURIComponent(hoursFromNow(20))}`);
    assert.equal(outside.body.data.length, 0);
  });
});

describe('Tarea 9.4 — permisos y aislamiento', () => {
  it('comercial crea y completa; solo lectura consulta; sin acceso 403', async () => {
    const client = await newClient();
    const activity = (await addActivity({ clientId: client.id, scheduledAt: hoursFromNow(3) }, 'sales')).body.data;
    assert.equal((await api('post', `/activities/${activity.id}/complete`, 'sales').send({})).status, 200);

    assert.equal((await api('get', '/activities', 'finance')).status, 200);
    assert.equal((await addActivity({ clientId: client.id }, 'finance')).status, 403);
    assert.equal((await api('delete', `/activities/${activity.id}`, 'finance')).status, 403);
    assert.equal((await api('get', '/activities', 'developer')).status, 403);
  });

  it('no permite ver ni modificar actividades de otra empresa (404) ni usar clientes ajenos', async () => {
    const other = await Company.create({ name: 'Otra', slug: `otra-${randomUUID().slice(0, 8)}` });
    otherCompanies.push(other);
    const client = await Client.create({ companyId: other.id, type: 'company', name: 'Ajeno' });
    const foreign = await ClientActivity.create({
      companyId: other.id, clientId: client.id, type: 'note', subject: 'Ajena', completedAt: new Date(),
    });

    assert.equal((await api('get', `/activities/${foreign.id}`)).status, 404);
    assert.equal((await api('patch', `/activities/${foreign.id}`).send({ subject: 'Mía' })).status, 404);
    assert.equal((await api('post', `/activities/${foreign.id}/complete`).send({})).status, 404);
    assert.equal((await api('delete', `/activities/${foreign.id}`)).status, 404);
    assert.equal((await addActivity({ clientId: client.id })).status, 422);
    assert.equal((await api('get', `/activities?clientId=${client.id}`)).body.data.length, 0);
  });
});
