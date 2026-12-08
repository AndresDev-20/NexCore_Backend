'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const {
  sequelize,
  Company,
  CompanyCurrency,
  ExchangeRate,
  AuditLog,
} = require('../src/api/models');
const { currencyInfo } = require('../src/utils/currency-info');
const { normalizeDecimal, sameDecimal } = require('../src/utils/decimal');
const { todayIn, addDays } = require('../src/utils/dates');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const createdUsers = [];
let nexoon;
const tokens = {};

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  for (const role of ['superadmin', 'finance', 'developer']) {
    const entry = await createTestUser({ role });
    createdUsers.push(entry);
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ identifier: entry.user.username, password: entry.password });
    tokens[role] = res.body.data.accessToken;
  }
});

after(async () => {
  await ExchangeRate.destroy({ where: { companyId: nexoon.id } });
  await CompanyCurrency.destroy({ where: { companyId: nexoon.id, currencyCode: ['MXN'] } });
  await CompanyCurrency.update({ isActive: true }, { where: { companyId: nexoon.id } });
  await AuditLog.destroy({ where: { companyId: nexoon.id } });
  await removeTestUsers(createdUsers);
  await sequelize.close();
});

const api = (method, path, role = 'superadmin') =>
  request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[role]}`);

/* ------------------------------------------------------------------ */

describe('Tarea 5.2 — utilidades', () => {
  it('currencyInfo usa datos ISO oficiales, con COP en 2 decimales', () => {
    assert.deepEqual(currencyInfo('usd'), {
      code: 'USD',
      name: 'Dólar estadounidense',
      symbol: '$',
      decimals: 2,
    });
    assert.equal(currencyInfo('COP').decimals, 2);
    assert.equal(currencyInfo('JPY').decimals, 0);
    assert.equal(currencyInfo('XYZ'), null);
  });

  it('compara decimales como texto exacto (sin errores de coma flotante)', () => {
    assert.equal(normalizeDecimal('4000.5', 6), '4000.500000');
    assert.equal(sameDecimal('123456789012.123456', '123456789012.123457', 6), false);
    // Con Number() serían "iguales": por eso no se usa.
    assert.equal(Number('123456789012.123456'), Number('123456789012.123457'));
  });
});

/* ------------------------------------------------------------------ */

describe('Tarea 5.2 — monedas de la empresa', () => {
  it('lista COP (base) primero y luego el resto por código', async () => {
    const res = await api('get', '/currencies', 'finance');

    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.map((c) => c.code), ['COP', 'EUR', 'USD']);
    assert.equal(res.body.data[0].isBase, true);
    assert.equal(res.body.data[0].decimals, 2);
  });

  it('sin settings.read responde 403', async () => {
    assert.equal((await api('get', '/currencies', 'developer')).status, 403);
  });

  it('el catálogo ofrece todas las monedas ISO', async () => {
    const res = await api('get', '/currencies/catalog', 'finance');
    assert.ok(res.body.data.length > 100);
    assert.ok(res.body.data.some((c) => c.code === 'MXN' && c.name === 'Peso mexicano'));
  });

  it('activar una moneda nueva la agrega al catálogo y audita', async () => {
    const res = await api('patch', '/currencies/mxn').send({ isActive: true });

    assert.equal(res.status, 200);
    assert.equal(res.body.data.code, 'MXN');
    assert.equal(res.body.data.isActive, true);

    const log = await AuditLog.findOne({ where: { action: 'currency.enabled', entityId: 'MXN' } });
    assert.ok(log);
  });

  it('desactivar y volver a activar; repetir el mismo estado no audita', async () => {
    await api('patch', '/currencies/EUR').send({ isActive: false });
    const disabled = await api('get', '/currencies', 'finance');
    assert.equal(disabled.body.data.find((c) => c.code === 'EUR').isActive, false);

    const before = await AuditLog.count({ where: { entityId: 'EUR' } });
    await api('patch', '/currencies/EUR').send({ isActive: false });
    assert.equal(await AuditLog.count({ where: { entityId: 'EUR' } }), before);

    await api('patch', '/currencies/EUR').send({ isActive: true });
  });

  it('no permite desactivar la moneda base', async () => {
    const res = await api('patch', '/currencies/COP').send({ isActive: false });
    assert.equal(res.status, 409);
    assert.match(res.body.error.message, /moneda base/);
  });

  it('rechaza códigos que no son ISO y valores no booleanos', async () => {
    assert.equal((await api('patch', '/currencies/XYZ').send({ isActive: true })).status, 404);
    assert.equal((await api('patch', '/currencies/USD').send({ isActive: 'si' })).status, 422);
  });

  it('modificar monedas exige settings.manage', async () => {
    const res = await api('patch', '/currencies/USD', 'finance').send({ isActive: false });
    assert.equal(res.status, 403);
  });
});

/* ------------------------------------------------------------------ */

describe('Tarea 5.2 — tasas de cambio', () => {
  it('registra una tasa, la normaliza a 6 decimales y audita', async () => {
    const res = await api('post', '/exchange-rates').send({
      currencyCode: 'usd',
      rate: '4012.5',
      effectiveDate: '2026-11-03',
      notes: 'TRM del día',
    });

    assert.equal(res.status, 201);
    assert.equal(res.body.data.currencyCode, 'USD');
    assert.equal(res.body.data.baseCurrency, 'COP');
    assert.equal(res.body.data.rate, '4012.500000');
    assert.equal(res.body.data.effectiveDate, '2026-11-03');
    assert.equal(res.body.data.source, 'manual');
    assert.ok(res.body.data.createdBy.fullName);

    const log = await AuditLog.findOne({ where: { action: 'exchange_rate.created', entityId: res.body.data.id } });
    assert.equal(log.newValues.rate, '4012.500000');
  });

  it('no permite dos tasas de la misma moneda el mismo día (409)', async () => {
    await api('post', '/exchange-rates').send({ currencyCode: 'USD', rate: '4000', effectiveDate: '2026-11-04' });
    const res = await api('post', '/exchange-rates').send({ currencyCode: 'USD', rate: '4001', effectiveDate: '2026-11-04' });

    assert.equal(res.status, 409);
    assert.match(res.body.error.message, /Edítala/);
  });

  it('valida la tasa: positiva, máximo 6 decimales, punto decimal', async () => {
    for (const rate of ['0', '-5', '4.1234567', '4,5', 'abc']) {
      const res = await api('post', '/exchange-rates').send({ currencyCode: 'USD', rate, effectiveDate: '2026-10-01' });
      assert.equal(res.status, 422, `debería rechazar la tasa "${rate}"`);
    }
  });

  it('no acepta tasas para la moneda base ni para monedas inactivas', async () => {
    const base = await api('post', '/exchange-rates').send({ currencyCode: 'COP', rate: '1', effectiveDate: '2026-10-02' });
    assert.equal(base.status, 422);
    assert.match(base.body.error.details[0].message, /moneda base/);

    await api('patch', '/currencies/EUR').send({ isActive: false });
    const inactive = await api('post', '/exchange-rates').send({ currencyCode: 'EUR', rate: '4300', effectiveDate: '2026-10-02' });
    assert.equal(inactive.status, 422);
    await api('patch', '/currencies/EUR').send({ isActive: true });
  });

  it('acepta hasta mañana como fecha de vigencia, no más adelante', async () => {
    const tomorrow = addDays(todayIn('America/Bogota'), 1);
    const later = addDays(tomorrow, 1);

    const ok = await api('post', '/exchange-rates').send({ currencyCode: 'EUR', rate: '4400', effectiveDate: tomorrow });
    assert.equal(ok.status, 201);

    const future = await api('post', '/exchange-rates').send({ currencyCode: 'EUR', rate: '4400', effectiveDate: later });
    assert.equal(future.status, 422);
  });

  it('editar la tasa audita el valor anterior; un valor equivalente no audita', async () => {
    const created = await api('post', '/exchange-rates').send({ currencyCode: 'USD', rate: '3990', effectiveDate: '2026-11-05' });
    const { id } = created.body.data;

    const same = await api('patch', `/exchange-rates/${id}`).send({ rate: '3990.000000' });
    assert.equal(same.status, 200);
    assert.equal(await AuditLog.count({ where: { action: 'exchange_rate.updated', entityId: id } }), 0);

    const res = await api('patch', `/exchange-rates/${id}`).send({ rate: '3995.25', notes: 'Corregida' });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.rate, '3995.250000');
    assert.ok(res.body.data.updatedBy.fullName);

    const log = await AuditLog.findOne({ where: { action: 'exchange_rate.updated', entityId: id } });
    assert.equal(log.oldValues.rate, '3990.000000');
    assert.equal(log.newValues.rate, '3995.250000');
  });

  it('la fecha y la moneda de una tasa no se pueden cambiar al editar', async () => {
    const created = await api('post', '/exchange-rates').send({ currencyCode: 'USD', rate: '3980', effectiveDate: '2026-11-06' });
    const res = await api('patch', `/exchange-rates/${created.body.data.id}`).send({
      currencyCode: 'EUR',
      effectiveDate: '2026-01-01',
    });
    assert.equal(res.body.data.currencyCode, 'USD');
    assert.equal(res.body.data.effectiveDate, '2026-11-06');
  });

  it('lista con filtros y paginación, de la más reciente a la más antigua', async () => {
    const res = await api('get', '/exchange-rates?currency=USD&from=2026-11-01&to=2026-11-30&limit=2', 'finance');

    assert.equal(res.status, 200);
    assert.equal(res.body.data.length, 2);
    assert.ok(res.body.data.every((r) => r.currencyCode === 'USD'));
    assert.ok(res.body.data[0].effectiveDate >= res.body.data[1].effectiveDate);
    assert.ok(res.body.meta.total >= 4);
  });

  it('crear o editar tasas exige settings.manage', async () => {
    const res = await api('post', '/exchange-rates', 'finance').send({ currencyCode: 'USD', rate: '4000', effectiveDate: '2026-09-01' });
    assert.equal(res.status, 403);
  });

  it('no se puede editar una tasa de otra empresa (404)', async () => {
    const other = await Company.create({ name: 'Otra', slug: `otra-${randomUUID().slice(0, 8)}` });
    const foreign = await ExchangeRate.create({
      companyId: other.id,
      currencyCode: 'USD',
      baseCurrency: 'COP',
      rate: '1',
      effectiveDate: '2026-11-01',
    });

    const res = await api('patch', `/exchange-rates/${foreign.id}`).send({ rate: '9999' });
    assert.equal(res.status, 404);
    assert.equal((await ExchangeRate.findByPk(foreign.id)).rate, '1.000000');

    await foreign.destroy();
    await other.destroy();
  });
});

/* ------------------------------------------------------------------ */

describe('Tarea 5.2 — tasa vigente en una fecha', () => {
  before(async () => {
    await api('post', '/exchange-rates').send({ currencyCode: 'USD', rate: '4100', effectiveDate: '2026-08-10' });
    await api('post', '/exchange-rates').send({ currencyCode: 'USD', rate: '4150', effectiveDate: '2026-08-20' });
  });

  it('usa la tasa más reciente que no sea posterior a la fecha', async () => {
    const res = await api('get', '/exchange-rates/effective?currency=USD&date=2026-08-25', 'finance');

    assert.equal(res.status, 200);
    assert.equal(res.body.data.rate, '4150.000000');
    assert.equal(res.body.data.effectiveDate, '2026-08-20');
    assert.equal(res.body.data.ageDays, 5);
  });

  it('en el mismo día de vigencia usa esa tasa', async () => {
    const res = await api('get', '/exchange-rates/effective?currency=USD&date=2026-08-10', 'finance');
    assert.equal(res.body.data.rate, '4100.000000');
    assert.equal(res.body.data.ageDays, 0);
  });

  it('antes de la primera tasa responde 404 RATE_NOT_FOUND', async () => {
    const res = await api('get', '/exchange-rates/effective?currency=USD&date=2020-01-01', 'finance');
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'RATE_NOT_FOUND');
  });

  it('para la moneda base siempre es 1', async () => {
    const res = await api('get', '/exchange-rates/effective?currency=COP&date=2020-01-01', 'finance');
    assert.equal(res.body.data.rate, '1.000000');
    assert.equal(res.body.data.isBase, true);
  });
});
