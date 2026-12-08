'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');
const { Op } = require('sequelize');

const app = require('../src/app');
const { sequelize, Company, CompanySetting, AuditLog } = require('../src/api/models');
const { nitCheckDigit, isValidNit } = require('../src/utils/nit');
const auditService = require('../src/services/audit.service');

const { diffValues } = auditService;
const { createTestUser, removeTestUsers } = require('./helpers/users');

const createdUsers = [];
let original;

before(async () => {
  const company = await Company.findOne({ where: { slug: 'nexoon' } });
  original = company.get({ plain: true });
});

after(async () => {
  // Deja la empresa como estaba para no afectar otras pruebas.
  await Company.update(
    {
      name: original.name,
      legalName: original.legalName,
      taxIdType: original.taxIdType,
      taxId: original.taxId,
      taxIdDv: original.taxIdDv,
      email: original.email,
      website: original.website,
      city: original.city,
    },
    { where: { id: original.id } }
  );
  await CompanySetting.update(
    { defaultPaymentTermsDays: 30, projectCodePrefix: 'PRJ-' },
    { where: { companyId: original.id } }
  );
  await AuditLog.destroy({ where: { companyId: original.id } });
  await removeTestUsers(createdUsers);
  await sequelize.close();
});

async function tokenFor(role) {
  const entry = await createTestUser({ role });
  createdUsers.push(entry);
  const res = await request(app)
    .post('/api/v1/auth/login')
    .send({ identifier: entry.user.username, password: entry.password });
  return { token: res.body.data.accessToken, user: entry.user };
}

const api = (method, path, token) =>
  request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${token}`);

/* ------------------------------------------------------------------ */

describe('Tarea 5.1 — dígito de verificación del NIT', () => {
  it('coincide con NIT públicos conocidos', () => {
    assert.equal(nitCheckDigit('800197268'), '4'); // DIAN
    assert.equal(nitCheckDigit('860002964'), '4'); // Banco de Bogotá
    assert.equal(nitCheckDigit('899999034'), '1'); // SENA
  });

  it('ignora puntos y rechaza dígitos incorrectos', () => {
    assert.equal(isValidNit('800.197.268', '4'), true);
    assert.equal(isValidNit('800197268', '5'), false);
  });
});

describe('Tarea 5.1 — diffValues (auditoría)', () => {
  it('devuelve solo lo que cambió y nunca campos sensibles', () => {
    const diff = diffValues(
      { name: 'A', city: 'Cali', passwordHash: 'x' },
      { name: 'B', city: 'Cali', passwordHash: 'y' }
    );
    assert.deepEqual(diff, { oldValues: { name: 'A' }, newValues: { name: 'B' } });
  });

  it('sin cambios devuelve null', () => {
    assert.equal(diffValues({ a: 1 }, { a: 1 }), null);
  });
});

/* ------------------------------------------------------------------ */

describe('Tarea 5.1 — GET/PATCH /company', () => {
  it('devuelve los datos de la empresa del usuario', async () => {
    const { token } = await tokenFor('finance'); // tiene company.read
    const res = await api('get', '/company', token);

    assert.equal(res.status, 200);
    assert.equal(res.body.data.slug, 'nexoon');
    assert.equal(res.body.data.baseCurrency, 'COP');
    assert.ok('taxIdDv' in res.body.data);
  });

  it('sin company.read responde 403', async () => {
    const { token } = await tokenFor('developer');
    assert.equal((await api('get', '/company', token)).status, 403);
  });

  it('solo quien tiene company.update puede modificarla (admin no)', async () => {
    const { token } = await tokenFor('admin');
    const res = await api('patch', '/company', token).send({ name: 'Intento' });
    assert.equal(res.status, 403);
  });

  it('actualiza datos válidos, normaliza y deja registro de auditoría', async () => {
    const { token, user } = await tokenFor('superadmin');
    const res = await api('patch', '/company', token).send({
      legalName: '  Nexoon S.A.S.  ',
      taxIdType: 'NIT',
      taxId: '800.197.268',
      taxIdDv: 4,
      email: 'Contacto@Nexoon.CO',
      website: 'https://nexoon.co',
      city: 'Bogotá',
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.data.legalName, 'Nexoon S.A.S.');
    assert.equal(res.body.data.taxId, '800197268');
    assert.equal(res.body.data.taxIdDv, '4');
    assert.equal(res.body.data.email, 'contacto@nexoon.co');

    const log = await AuditLog.findOne({
      where: { action: 'company.updated', userId: user.id },
      order: [['createdAt', 'DESC']],
    });
    assert.ok(log, 'debe existir el registro de auditoría');
    assert.equal(log.entityId, original.id);
    assert.equal(log.newValues.legalName, 'Nexoon S.A.S.');
    assert.equal(log.oldValues.legalName, original.legalName ?? null);
    assert.ok(!('name' in log.newValues), 'solo guarda los campos que cambiaron');
  });

  it('rechaza un NIT con dígito de verificación incorrecto e indica el correcto', async () => {
    const { token } = await tokenFor('superadmin');
    const res = await api('patch', '/company', token).send({
      taxIdType: 'NIT',
      taxId: '860002964',
      taxIdDv: '9',
    });

    assert.equal(res.status, 422);
    assert.equal(res.body.error.details[0].field, 'taxIdDv');
    assert.match(res.body.error.details[0].message, /debería ser 4/);
  });

  it('valida formato de correo, sitio web, país y zona horaria', async () => {
    const { token } = await tokenFor('superadmin');
    const res = await api('patch', '/company', token).send({
      email: 'no-es-correo',
      website: 'nexoon.co',
      countryCode: 'COL',
      timezone: 'Marte/Base',
    });

    assert.equal(res.status, 422);
    assert.deepEqual(
      res.body.error.details.map((d) => d.field).sort(),
      ['countryCode', 'email', 'timezone', 'website']
    );
  });

  it('ignora campos protegidos (slug, moneda base, estado, id de empresa)', async () => {
    const { token } = await tokenFor('superadmin');
    const res = await api('patch', '/company', token).send({
      slug: 'hackeada',
      baseCurrency: 'USD',
      status: 'suspended',
      id: randomUUID(),
      companyId: randomUUID(),
    });

    assert.equal(res.status, 200);
    const company = await Company.findByPk(original.id);
    assert.equal(company.slug, 'nexoon');
    assert.equal(company.baseCurrency, 'COP');
    assert.equal(company.status, 'active');
  });

  it('vaciar un dato opcional con "" lo deja en null', async () => {
    const { token } = await tokenFor('superadmin');
    await api('patch', '/company', token).send({ city: 'Medellín' });
    const res = await api('patch', '/company', token).send({ city: '' });

    assert.equal(res.status, 200);
    assert.equal(res.body.data.city, null);
  });

  it('si falla la auditoría, el cambio tampoco se guarda (misma transacción)', async (t) => {
    const { token } = await tokenFor('superadmin');
    const before = (await Company.findByPk(original.id)).legalName;
    t.mock.method(auditService, 'record', async () => {
      throw new Error('fallo simulado de auditoría');
    });

    const res = await api('patch', '/company', token).send({ legalName: 'No debería guardarse' });
    assert.equal(res.status, 500);
    assert.equal((await Company.findByPk(original.id)).legalName, before);
  });

  it('un PATCH sin cambios reales no genera auditoría', async () => {
    const { token, user } = await tokenFor('superadmin');
    const current = (await api('get', '/company', token)).body.data;
    await api('patch', '/company', token).send({ name: current.name });

    // Desde la Fase 29 el inicio de sesión también se audita (auth.*): aquí solo cuentan los cambios de datos.
    const logs = await AuditLog.count({ where: { userId: user.id, action: { [Op.notLike]: 'auth.%' } } });
    assert.equal(logs, 0);
  });
});

/* ------------------------------------------------------------------ */

describe('Tarea 5.1 — GET/PATCH /company/settings', () => {
  it('devuelve las preferencias por defecto', async () => {
    const { token } = await tokenFor('finance');
    const res = await api('get', '/company/settings', token);

    assert.equal(res.status, 200);
    assert.equal(res.body.data.defaultPaymentTermsDays, 30);
    assert.equal(res.body.data.fiscalYearStartMonth, 1);
    assert.equal(res.body.data.projectCodePrefix, 'PRJ-');
  });

  it('actualiza, normaliza el prefijo y audita', async () => {
    const { token, user } = await tokenFor('superadmin');
    const res = await api('patch', '/company/settings', token).send({
      defaultPaymentTermsDays: '15',
      projectCodePrefix: 'nx-',
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.data.defaultPaymentTermsDays, 15);
    assert.equal(res.body.data.projectCodePrefix, 'NX-');

    const log = await AuditLog.findOne({ where: { action: 'company_settings.updated', userId: user.id } });
    assert.deepEqual(log.oldValues, { defaultPaymentTermsDays: 30, projectCodePrefix: 'PRJ-' });
  });

  it('rechaza valores fuera de rango', async () => {
    const { token } = await tokenFor('superadmin');
    const res = await api('patch', '/company/settings', token).send({
      defaultPaymentTermsDays: 500,
      fiscalYearStartMonth: 13,
      payableCodePrefix: 'DEMASIADO-LARGO',
    });

    assert.equal(res.status, 422);
    assert.equal(res.body.error.details.length, 3);
  });
});

/* ------------------------------------------------------------------ */

describe('Tarea 5.1 — GET /audit-logs', () => {
  it('lista el registro con usuario, paginación y filtros', async () => {
    const { token: superToken } = await tokenFor('superadmin');
    await api('patch', '/company', superToken).send({ city: `Ciudad ${Date.now()}` });

    const { token } = await tokenFor('admin'); // admin tiene audit.read
    const res = await api('get', '/audit-logs?entityType=company&limit=5', token);

    assert.equal(res.status, 200);
    assert.ok(res.body.data.length >= 1);
    assert.ok(res.body.data.every((log) => log.entityType === 'company'));
    assert.ok(res.body.data[0].user.fullName);
    assert.equal(res.body.meta.limit, 5);
  });

  it('respeta el orden exacto aunque varias acciones ocurran en el mismo segundo', async () => {
    const { token } = await tokenFor('superadmin');
    const actions = Array.from({ length: 6 }, (_, i) => `orden.prueba.${i}`);
    for (const action of actions) {
      await AuditLog.create({ companyId: original.id, action, entityType: 'orden_prueba' });
    }

    const res = await api('get', '/audit-logs?entityType=orden_prueba', token);
    assert.deepEqual(res.body.data.map((log) => log.action), [...actions].reverse());
  });

  it('sin audit.read responde 403', async () => {
    const { token } = await tokenFor('finance');
    assert.equal((await api('get', '/audit-logs', token)).status, 403);
  });

  it('no muestra registros de otra empresa', async () => {
    const other = await Company.create({ name: 'Otra', slug: `otra-${randomUUID().slice(0, 8)}` });
    await AuditLog.create({ companyId: other.id, action: 'secreto.ajeno', entityType: 'company' });

    const { token } = await tokenFor('superadmin');
    const res = await api('get', '/audit-logs?action=secreto.ajeno', token);
    assert.equal(res.body.data.length, 0);

    await AuditLog.destroy({ where: { companyId: other.id } });
    await other.destroy();
  });
});
