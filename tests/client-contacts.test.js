'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const { sequelize, Company, Client, ClientContact, AuditLog } = require('../src/api/models');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const trackedUsers = [];
const tokens = {};
const otherCompanies = [];
let nexoon;

async function loginAs(roleSlug, key) {
  const entry = await createTestUser({ role: roleSlug });
  trackedUsers.push(entry);
  const res = await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password });
  tokens[key] = res.body.data.accessToken;
}

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  await loginAs('admin', 'admin');
  await loginAs('sales', 'sales'); // leer, crear y editar
  await loginAs('finance', 'finance'); // solo leer
  await loginAs('developer', 'developer'); // sin acceso
});

after(async () => {
  const companyIds = [nexoon.id, ...otherCompanies.map((c) => c.id)];
  await ClientContact.destroy({ where: { companyId: companyIds } });
  await Client.destroy({ where: { companyId: companyIds } });
  await AuditLog.destroy({ where: { companyId: nexoon.id } });
  await removeTestUsers(trackedUsers);
  await Company.destroy({ where: { id: otherCompanies.map((c) => c.id) } });
  await sequelize.close();
});

const api = (method, path, who = 'admin') =>
  request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);

async function newClient(name = `Cliente ${randomUUID().slice(0, 6)}`) {
  const res = await api('post', '/clients').send({ type: 'company', name });
  return res.body.data.id;
}

const addContact = (clientId, data, who) => api('post', `/clients/${clientId}/contacts`, who).send(data);

async function contactsOf(clientId) {
  return (await api('get', `/clients/${clientId}/contacts`)).body.data;
}

/* ------------------------------------------------------------------ */

describe('Tarea 9.2 — crear contactos', () => {
  it('el primer contacto queda como principal y se audita', async () => {
    const clientId = await newClient();
    const res = await addContact(clientId, { fullName: 'Ana Torres', jobTitle: 'Gerente', email: 'ANA@cliente.co' });

    assert.equal(res.status, 201);
    assert.equal(res.body.data.isPrimary, true);
    assert.equal(res.body.data.email, 'ana@cliente.co');
    assert.ok(await AuditLog.findOne({ where: { action: 'client_contact.created', entityId: res.body.data.id } }));

    const second = await addContact(clientId, { fullName: 'Luis Peña' });
    assert.equal(second.body.data.isPrimary, false);
  });

  it('crear uno nuevo como principal desmarca al anterior (siempre uno solo)', async () => {
    const clientId = await newClient();
    const first = (await addContact(clientId, { fullName: 'Primero' })).body.data;
    const second = (await addContact(clientId, { fullName: 'Segundo', isPrimary: true })).body.data;

    assert.equal(second.isPrimary, true);
    const contacts = await contactsOf(clientId);
    assert.deepEqual(contacts.filter((c) => c.isPrimary).map((c) => c.id), [second.id]);
    assert.equal(contacts[0].id, second.id, 'el principal va primero');
    const unmarked = await AuditLog.findOne({ where: { action: 'client_contact.updated', entityId: first.id } });
    assert.deepEqual(unmarked.newValues, { isPrimary: false });
  });

  it('valida los datos del contacto', async () => {
    const clientId = await newClient();
    for (const data of [{}, { fullName: 'A' }, { fullName: 'Ana', email: 'x' }, { fullName: 'Ana', phone: 'abc' }, { fullName: 'Ana', isPrimary: 'si' }]) {
      const res = await addContact(clientId, data);
      assert.equal(res.status, 422, `debería rechazar ${JSON.stringify(data)}`);
    }
  });
});

describe('Tarea 9.2 — editar y eliminar', () => {
  it('marcar otro como principal lo cambia; el principal no se desmarca directamente', async () => {
    const clientId = await newClient();
    const first = (await addContact(clientId, { fullName: 'Uno' })).body.data;
    const second = (await addContact(clientId, { fullName: 'Dos' })).body.data;

    const unset = await api('patch', `/contacts/${first.id}`).send({ isPrimary: false });
    assert.equal(unset.status, 422);

    const promote = await api('patch', `/contacts/${second.id}`).send({ isPrimary: true, jobTitle: 'Compras' });
    assert.equal(promote.status, 200);
    assert.equal(promote.body.data.isPrimary, true);
    assert.equal(promote.body.data.jobTitle, 'Compras');

    const contacts = await contactsOf(clientId);
    assert.deepEqual(contacts.filter((c) => c.isPrimary).map((c) => c.id), [second.id]);
  });

  it('al eliminar el principal pasa a serlo el contacto más antiguo', async () => {
    const clientId = await newClient();
    const first = (await addContact(clientId, { fullName: 'Principal' })).body.data;
    const older = (await addContact(clientId, { fullName: 'Antiguo' })).body.data;
    await addContact(clientId, { fullName: 'Reciente' });

    const res = await api('delete', `/contacts/${first.id}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.newPrimaryContactId, older.id);

    const contacts = await contactsOf(clientId);
    assert.equal(contacts.length, 2);
    assert.deepEqual(contacts.filter((c) => c.isPrimary).map((c) => c.id), [older.id]);

    const log = await AuditLog.findOne({ where: { action: 'client_contact.deleted', entityId: first.id } });
    assert.equal(log.oldValues.fullName, 'Principal', 'la auditoría conserva los datos eliminados');
  });

  it('eliminar el único contacto deja al cliente sin contactos', async () => {
    const clientId = await newClient();
    const only = (await addContact(clientId, { fullName: 'Único' })).body.data;
    const res = await api('delete', `/contacts/${only.id}`);
    assert.equal(res.body.data.newPrimaryContactId, null);
    assert.equal((await contactsOf(clientId)).length, 0);
  });

  it('un cliente archivado no admite cambios en sus contactos', async () => {
    const clientId = await newClient();
    const contact = (await addContact(clientId, { fullName: 'Contacto' })).body.data;
    await api('post', `/clients/${clientId}/archive`);

    assert.equal((await addContact(clientId, { fullName: 'Nuevo' })).status, 409);
    assert.equal((await api('patch', `/contacts/${contact.id}`).send({ phone: '3001234567' })).status, 409);
    assert.equal((await api('delete', `/contacts/${contact.id}`)).status, 409);
    assert.equal((await api('get', `/clients/${clientId}/contacts`)).status, 200, 'sí se pueden consultar');
  });
});

describe('Tarea 9.2 — contacto principal en clientes', () => {
  it('el listado y el detalle del cliente muestran el contacto principal', async () => {
    const name = `Con contacto ${randomUUID().slice(0, 6)}`;
    const clientId = await newClient(name);
    await addContact(clientId, { fullName: 'Marta Díaz', phone: '+57 300 123 4567' });
    await addContact(clientId, { fullName: 'Otro' });

    const list = await api('get', `/clients?search=${encodeURIComponent(name)}`);
    assert.equal(list.body.data[0].primaryContact.fullName, 'Marta Díaz');
    assert.equal(list.body.meta.total, 1, 'los contactos no duplican filas en el conteo');

    const detail = await api('get', `/clients/${clientId}`);
    assert.equal(detail.body.data.primaryContact.phone, '+57 300 123 4567');
    assert.equal(detail.body.data.contacts.length, 2);

    const noContacts = await api('get', `/clients/${await newClient()}`);
    assert.equal(noContacts.body.data.primaryContact, null);
    assert.deepEqual(noContacts.body.data.contacts, []);
  });
});

describe('Tarea 9.2 — permisos y aislamiento', () => {
  it('el comercial crea, edita y elimina; solo lectura consulta; sin acceso 403', async () => {
    const clientId = await newClient();
    const created = await addContact(clientId, { fullName: 'Del comercial' }, 'sales');
    assert.equal(created.status, 201);
    assert.equal((await api('patch', `/contacts/${created.body.data.id}`, 'sales').send({ jobTitle: 'CTO' })).status, 200);

    assert.equal((await api('get', `/clients/${clientId}/contacts`, 'finance')).status, 200);
    assert.equal((await addContact(clientId, { fullName: 'No' }, 'finance')).status, 403);
    assert.equal((await api('delete', `/contacts/${created.body.data.id}`, 'finance')).status, 403);
    assert.equal((await api('get', `/clients/${clientId}/contacts`, 'developer')).status, 403);

    assert.equal((await api('delete', `/contacts/${created.body.data.id}`, 'sales')).status, 200);
  });

  it('no permite ver, crear ni modificar contactos de otra empresa (404)', async () => {
    const other = await Company.create({ name: 'Ajena', slug: `ajena-${randomUUID().slice(0, 8)}` });
    otherCompanies.push(other);
    const foreignClient = await Client.create({ companyId: other.id, type: 'company', name: 'Cliente ajeno' });
    const foreignContact = await ClientContact.create({ companyId: other.id, clientId: foreignClient.id, fullName: 'Ajeno', isPrimary: true });

    assert.equal((await api('get', `/clients/${foreignClient.id}/contacts`)).status, 404);
    assert.equal((await addContact(foreignClient.id, { fullName: 'Intruso' })).status, 404);
    assert.equal((await api('patch', `/contacts/${foreignContact.id}`).send({ fullName: 'Cambiado' })).status, 404);
    assert.equal((await api('delete', `/contacts/${foreignContact.id}`)).status, 404);
  });
});
