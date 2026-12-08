'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const { sequelize, Company, User, Client, AuditLog } = require('../src/api/models');
const { todayIn } = require('../src/utils/dates');
const { nitCheckDigit } = require('../src/utils/nit');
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
  await loginAs('admin', 'admin'); // clients.* (incluye archivar)
  await loginAs('sales', 'sales'); // leer, crear, editar (no archivar)
  await loginAs('finance', 'finance'); // solo clients.read
  await loginAs('developer', 'developer'); // sin acceso a clientes
});

after(async () => {
  await Client.destroy({ where: { companyId: [nexoon.id, ...otherCompanies.map((c) => c.id)] } });
  await AuditLog.destroy({ where: { companyId: nexoon.id } });
  await removeTestUsers(trackedUsers);
  await User.destroy({ where: { companyId: otherCompanies.map((c) => c.id) }, force: true });
  await Company.destroy({ where: { id: otherCompanies.map((c) => c.id) } });
  await sequelize.close();
});

const api = (method, path, who = 'admin') =>
  request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);

/** NIT aleatorio de 9 dígitos con su dígito de verificación correcto. */
function randomNit() {
  const taxId = String(Math.floor(800_000_000 + Math.random() * 199_999_999));
  return { taxIdType: 'NIT', taxId, taxIdDv: nitCheckDigit(taxId) };
}

const base = (extra = {}) => ({ type: 'company', name: 'Comercializadora Andina S.A.S.', ...extra });

/* ------------------------------------------------------------------ */

describe('Tarea 9.1 — crear clientes y prospectos', () => {
  it('crea un prospecto por defecto, con país CO, y lo audita', async () => {
    const res = await api('post', '/clients').send(base({ ...randomNit(), email: 'Compras@Andina.CO', source: 'referral' }));

    assert.equal(res.status, 201);
    const client = res.body.data;
    assert.equal(client.status, 'prospect');
    assert.equal(client.countryCode, 'CO');
    assert.equal(client.becameClientAt, null);
    assert.equal(client.email, 'compras@andina.co');
    assert.equal(client.isArchived, false);
    assert.ok(await AuditLog.findOne({ where: { action: 'client.created', entityId: client.id } }));
  });

  it('crear directamente como cliente guarda la fecha de conversión', async () => {
    const res = await api('post', '/clients').send(base({ name: 'Cliente directo', status: 'client' }));
    assert.equal(res.status, 201);
    assert.equal(res.body.data.becameClientAt, todayIn(nexoon.timezone));
  });

  it('valida el dígito de verificación del NIT e indica el correcto', async () => {
    const { taxId, taxIdDv } = randomNit();
    const wrongDv = String((Number(taxIdDv) + 1) % 10);

    const wrong = await api('post', '/clients').send(base({ taxIdType: 'NIT', taxId, taxIdDv: wrongDv }));
    assert.equal(wrong.status, 422);
    assert.equal(wrong.body.error.details[0].field, 'taxIdDv');
    assert.match(wrong.body.error.details[0].message, new RegExp(`debería ser ${taxIdDv}`));

    const missing = await api('post', '/clients').send(base({ taxIdType: 'NIT', taxId }));
    assert.equal(missing.status, 422);
    assert.equal(missing.body.error.details[0].field, 'taxIdDv');

    const dvWithoutNit = await api('post', '/clients').send(base({ taxIdType: 'CC', taxId: '1020304050', taxIdDv: '3' }));
    assert.equal(dvWithoutNit.status, 422);
  });

  it('tipo y número de identificación van juntos', async () => {
    const onlyType = await api('post', '/clients').send(base({ taxIdType: 'CC' }));
    assert.equal(onlyType.status, 422);
    assert.equal(onlyType.body.error.details[0].field, 'taxId');

    const onlyNumber = await api('post', '/clients').send(base({ taxId: '1020304050' }));
    assert.equal(onlyNumber.status, 422);
    assert.equal(onlyNumber.body.error.details[0].field, 'taxIdType');
  });

  it('no repite la identificación dentro de la empresa (409)', async () => {
    const nit = randomNit();
    assert.equal((await api('post', '/clients').send(base(nit))).status, 201);
    const duplicate = await api('post', '/clients').send(base({ name: 'Otra razón social', ...nit }));
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.error.details[0].field, 'taxId');
  });

  it('rechaza datos con formato inválido', async () => {
    const cases = [
      { type: 'other' },
      { name: 'X' },
      { countryCode: 'COL' },
      { email: 'no-es-correo' },
      { website: 'andina.co' },
      { phone: 'abc' },
      { status: 'won' },
      { source: 'tv' },
    ];
    for (const extra of cases) {
      const res = await api('post', '/clients').send(base(extra));
      assert.equal(res.status, 422, `debería rechazar ${JSON.stringify(extra)}`);
    }
  });

  it('el responsable debe ser un usuario activo de la empresa', async () => {
    const ok = await api('post', '/clients').send(base({ name: 'Con responsable', ownerUserId: users.sales.id }));
    assert.equal(ok.status, 201);
    assert.equal(ok.body.data.owner.username, users.sales.username);

    const inactive = await createTestUser({ role: 'sales', status: 'inactive' });
    trackedUsers.push(inactive);
    const withInactive = await api('post', '/clients').send(base({ ownerUserId: inactive.user.id }));
    assert.equal(withInactive.status, 422);
    assert.equal(withInactive.body.error.details[0].field, 'ownerUserId');

    const other = await Company.create({ name: 'Otra', slug: `otra-${randomUUID().slice(0, 8)}` });
    otherCompanies.push(other);
    const foreignUser = await User.create({
      companyId: other.id, fullName: 'Ajeno', username: `ajeno.${randomUUID().slice(0, 6)}`, passwordHash: 'x'.repeat(60),
    });
    const foreign = await api('post', '/clients').send(base({ ownerUserId: foreignUser.id }));
    assert.equal(foreign.status, 422);
  });
});

describe('Tarea 9.1 — editar y ciclo de vida', () => {
  it('prospecto → cliente guarda la fecha; un cliente no vuelve a prospecto', async () => {
    const { body } = await api('post', '/clients').send(base({ name: 'Prospecto que compra' }));
    const id = body.data.id;

    const converted = await api('patch', `/clients/${id}`).send({ status: 'client' });
    assert.equal(converted.status, 200);
    assert.equal(converted.body.data.becameClientAt, todayIn(nexoon.timezone));

    const back = await api('patch', `/clients/${id}`).send({ status: 'prospect' });
    assert.equal(back.status, 422);

    const inactive = await api('patch', `/clients/${id}`).send({ status: 'inactive' });
    assert.equal(inactive.status, 200);
    assert.equal(inactive.body.data.becameClientAt, todayIn(nexoon.timezone), 'la fecha de conversión se conserva');
  });

  it('al dejar de ser NIT se borra el dígito de verificación', async () => {
    const { body } = await api('post', '/clients').send(base({ name: 'Cambia de tipo', ...randomNit() }));
    const res = await api('patch', `/clients/${body.data.id}`).send({ taxIdType: 'FOREIGN_TAX_ID', taxId: 'EIN-12-3456789' });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.taxIdDv, null);
    assert.equal(res.body.data.taxId, 'EIN-12-3456789');
  });

  it('audita solo lo que cambió y no audita si no hay cambios', async () => {
    const { body } = await api('post', '/clients').send(base({ name: 'Auditado', city: 'Medellín' }));
    const id = body.data.id;

    await api('patch', `/clients/${id}`).send({ city: 'Bogotá', name: 'Auditado' });
    const logs = await AuditLog.findAll({ where: { action: 'client.updated', entityId: id } });
    assert.equal(logs.length, 1);
    assert.deepEqual(logs[0].oldValues, { city: 'Medellín' });
    assert.deepEqual(logs[0].newValues, { city: 'Bogotá' });

    await api('patch', `/clients/${id}`).send({ city: 'Bogotá' });
    assert.equal(await AuditLog.count({ where: { action: 'client.updated', entityId: id } }), 1);
  });

  it('el comercial edita pero no archiva', async () => {
    const { body } = await api('post', '/clients', 'sales').send(base({ name: 'Del comercial' }));
    assert.equal(body.data.status, 'prospect');
    assert.equal((await api('patch', `/clients/${body.data.id}`, 'sales').send({ city: 'Cali' })).status, 200);
    assert.equal((await api('post', `/clients/${body.data.id}/archive`, 'sales')).status, 403);
  });
});

describe('Tarea 9.1 — archivar', () => {
  it('archiva y desarchiva con auditoría; archivado no se edita ni aparece por defecto', async () => {
    const { body } = await api('post', '/clients').send(base({ name: 'Cliente para archivar' }));
    const id = body.data.id;

    const archived = await api('post', `/clients/${id}/archive`);
    assert.equal(archived.status, 200);
    assert.equal(archived.body.data.isArchived, true);
    assert.equal((await api('post', `/clients/${id}/archive`)).status, 409);
    assert.equal((await api('patch', `/clients/${id}`).send({ city: 'Pasto' })).status, 409);

    const active = await api('get', '/clients?search=para%20archivar');
    assert.equal(active.body.data.length, 0);
    const onlyArchived = await api('get', '/clients?search=para%20archivar&archived=true');
    assert.equal(onlyArchived.body.data.length, 1);

    const restored = await api('post', `/clients/${id}/unarchive`);
    assert.equal(restored.status, 200);
    assert.equal(restored.body.data.isArchived, false);
    assert.ok(await AuditLog.findOne({ where: { action: 'client.archived', entityId: id } }));
    assert.ok(await AuditLog.findOne({ where: { action: 'client.unarchived', entityId: id } }));
  });
});

describe('Tarea 9.1 — listado, permisos y aislamiento', () => {
  it('busca por nombre, identificación o ciudad y filtra por estado y responsable', async () => {
    const nit = randomNit();
    await api('post', '/clients').send(base({ name: 'Zeta Logística', city: 'Barranquilla', status: 'client', ownerUserId: users.sales.id, ...nit }));

    const byNit = await api('get', `/clients?search=${nit.taxId}`);
    assert.equal(byNit.body.data.length, 1);
    assert.equal(byNit.body.data[0].name, 'Zeta Logística');

    const byCity = await api('get', '/clients?search=Barranquilla&status=client');
    assert.equal(byCity.body.data.length, 1);

    const byOwner = await api('get', `/clients?ownerId=${users.sales.id}`);
    assert.ok(byOwner.body.data.every((c) => c.owner?.id === users.sales.id));

    const prospects = await api('get', '/clients?status=prospect&limit=100');
    assert.ok(prospects.body.data.every((c) => c.status === 'prospect'));
    assert.ok(prospects.body.meta.total >= 1);
  });

  it('solo lectura puede ver pero no crear; sin clients.read responde 403', async () => {
    assert.equal((await api('get', '/clients', 'finance')).status, 200);
    assert.equal((await api('post', '/clients', 'finance').send(base())).status, 403);
    assert.equal((await api('get', '/clients', 'developer')).status, 403);
  });

  it('no permite ver ni editar clientes de otra empresa (404)', async () => {
    const other = await Company.create({ name: 'Ajena', slug: `ajena-${randomUUID().slice(0, 8)}` });
    otherCompanies.push(other);
    const foreign = await Client.create({ companyId: other.id, type: 'company', name: 'Cliente ajeno' });

    assert.equal((await api('get', `/clients/${foreign.id}`)).status, 404);
    assert.equal((await api('patch', `/clients/${foreign.id}`).send({ city: 'X' })).status, 404);
    assert.equal((await api('post', `/clients/${foreign.id}/archive`)).status, 404);

    const list = await api('get', '/clients?search=ajeno&archived=all');
    assert.equal(list.body.data.length, 0);
  });
});
