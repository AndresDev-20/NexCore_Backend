'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const {
  sequelize, Company, CompanyCurrency, CompanySequence, Category, Client, Contract, RecurringService, ExchangeRate, AuditLog,
} = require('../src/api/models');
const { addDays, addMonths } = require('../src/utils/dates');
const { today } = require('../src/services/finance-document.helpers');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const trackedUsers = [];
const tokens = {};
const createdClients = [];
let nexoon;
let day;
let income;
let expense;
let originalCurrencies = [];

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
  expense = await Category.findOne({ where: { companyId: nexoon.id, type: 'expense', isActive: true } });
  originalCurrencies = await CompanyCurrency.findAll({ where: { companyId: nexoon.id }, raw: true });
  await CompanyCurrency.upsert({ companyId: nexoon.id, currencyCode: 'USD', isActive: true });
  await CompanyCurrency.upsert({ companyId: nexoon.id, currencyCode: 'EUR', isActive: true });
  await loginAs('admin', 'admin');
  await loginAs('project_manager', 'pm'); // solo lectura
});

after(async () => {
  const contracts = await Contract.findAll({ where: { clientId: createdClients }, attributes: ['id'], raw: true });
  const contractIds = contracts.map((c) => c.id);
  await RecurringService.destroy({ where: { contractId: contractIds } });
  await Contract.destroy({ where: { id: contractIds } });
  await Client.destroy({ where: { id: createdClients }, force: true });
  await ExchangeRate.destroy({ where: { companyId: nexoon.id, notes: 'prueba-mrr' } });
  await CompanyCurrency.destroy({ where: { companyId: nexoon.id } });
  await CompanyCurrency.bulkCreate(originalCurrencies);
  await CompanySequence.destroy({ where: { companyId: nexoon.id, name: 'contract' } });
  await AuditLog.destroy({ where: { companyId: nexoon.id, entityType: ['contract', 'recurring_service'] } });
  await removeTestUsers(trackedUsers);
  await sequelize.close();
});

const api = (method, path, who = 'admin') =>
  request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);

async function activeContract(extra = {}) {
  const client = await Client.create({ companyId: nexoon.id, type: 'company', name: `Cliente ${randomUUID().slice(0, 6)}`, status: 'client' });
  createdClients.push(client.id);
  const res = await api('post', '/contracts').send({ clientId: client.id, title: 'Mantenimiento', type: 'maintenance', startDate: '2026-01-01', ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const activated = await api('post', `/contracts/${res.body.data.id}/status`).send({ status: 'active' });
  assert.equal(activated.status, 200, JSON.stringify(activated.body));
  return activated.body.data;
}

const addService = async (contractId, body, status = 201) => {
  const res = await api('post', `/contracts/${contractId}/services`).send({ categoryId: income.id, name: 'Mantenimiento mensual', ...body });
  assert.equal(res.status, status, JSON.stringify(res.body));
  return res.body;
};

describe('Servicios recurrentes', () => {
  it('crea servicios con períodos desde su inicio (fin de mes ajustado) e importe mensual equivalente', async () => {
    const contract = await activeContract();
    const { data: monthly } = await addService(contract.id, { subtotal: '1500000', taxAmount: '285000', currencyCode: 'COP', billingCycle: 'monthly', startDate: '2026-01-31' });
    assert.equal(monthly.total, '1785000.00');
    assert.equal(monthly.monthlyAmount, '1500000.00');
    assert.equal(monthly.nextBillingDate, '2026-01-31');
    assert.deepEqual(monthly.nextPeriod, { start: '2026-01-31', end: '2026-02-27' });
    assert.equal(monthly.contract.id, contract.id);

    const { data: quarterly } = await addService(contract.id, { name: 'Hosting', subtotal: '300', currencyCode: 'USD', billingCycle: 'quarterly' });
    assert.equal(quarterly.startDate, '2026-01-01', 'por defecto, el inicio del contrato');
    assert.equal(quarterly.monthlyAmount, '100.00');

    // Con fin: el último período termina en la fecha de fin; después ya no hay próximo cobro.
    const { data: short } = await addService(contract.id, { name: 'Soporte', subtotal: '100', currencyCode: 'COP', billingCycle: 'annual', startDate: '2026-02-01', endDate: '2026-06-30' });
    assert.deepEqual(short.nextPeriod, { start: '2026-02-01', end: '2026-06-30' });

    const listed = await api('get', `/contracts/${contract.id}/services`, 'pm');
    assert.equal(listed.status, 200);
    assert.equal(listed.body.data.length, 3);
    assert.ok(await AuditLog.findOne({ where: { entityType: 'recurring_service', entityId: monthly.id, action: 'recurring_service.created' } }));
  });

  it('valida categoría, importes, fechas, contrato cerrado y permisos', async () => {
    const contract = await activeContract();
    const base = { subtotal: '100', billingCycle: 'monthly' };
    for (const [body, field] of [
      [{ ...base, categoryId: expense.id }, 'categoryId'],
      [{ ...base, subtotal: '0' }, 'subtotal'],
      [{ ...base, billingCycle: 'weekly' }, 'billingCycle'],
      [{ ...base, startDate: '2025-12-01' }, 'startDate'],
      [{ ...base, startDate: '2026-03-01', endDate: '2026-02-01' }, 'endDate'],
    ]) {
      const res = await api('post', `/contracts/${contract.id}/services`).send({ categoryId: income.id, name: 'Servicio', ...body });
      assert.equal(res.status, 422, `${field}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.error.details[0].field, field);
    }
    assert.equal((await api('post', `/contracts/${contract.id}/services`, 'pm').send({ categoryId: income.id, name: 'Servicio', ...base })).status, 403);
    await api('post', `/contracts/${contract.id}/status`).send({ status: 'ended' });
    assert.equal((await api('post', `/contracts/${contract.id}/services`).send({ categoryId: income.id, name: 'Servicio', ...base })).status, 409);
  });

  it('edita libremente antes del primer cobro; después, inicio, moneda y periodicidad quedan fijos', async () => {
    const contract = await activeContract();
    const { data: service } = await addService(contract.id, { subtotal: '100', currencyCode: 'COP', billingCycle: 'monthly', startDate: '2026-03-15' });

    const moved = await api('patch', `/recurring-services/${service.id}`).send({ startDate: '2026-04-30', billingCycle: 'semiannual' });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.equal(moved.body.data.nextBillingDate, '2026-04-30');
    assert.deepEqual(moved.body.data.nextPeriod, { start: '2026-04-30', end: '2026-10-29' });

    // Simula que ya se cobró el primer período (lo hará la 17.3).
    await RecurringService.update({ nextPeriodIndex: 1, nextBillingDate: '2026-10-30' }, { where: { id: service.id } });
    const locked = await api('patch', `/recurring-services/${service.id}`).send({ billingCycle: 'monthly' });
    assert.equal(locked.status, 409);
    const raised = await api('patch', `/recurring-services/${service.id}`).send({ subtotal: '120', taxAmount: '22.8' });
    assert.equal(raised.status, 200);
    assert.equal(raised.body.data.total, '142.80');
  });

  it('pausa y reanuda sin cobrar los períodos de la pausa; terminar el contrato termina sus servicios', async () => {
    const contract = await activeContract();
    const start = addMonths(day, -4);
    const { data: service } = await addService(contract.id, { subtotal: '100', currencyCode: 'COP', billingCycle: 'monthly', startDate: start });

    const paused = await api('post', `/recurring-services/${service.id}/status`).send({ status: 'paused', date: addDays(day, -100) });
    assert.equal(paused.status, 200);
    assert.equal(paused.body.data.pausedOn, addDays(day, -100));
    assert.equal((await api('post', `/recurring-services/${service.id}/status`).send({ status: 'paused' })).status, 409);

    const resumed = await api('post', `/recurring-services/${service.id}/status`).send({ status: 'active' });
    assert.equal(resumed.status, 200);
    assert.equal(resumed.body.data.nextPeriodIndex, 4, 'los 4 períodos que empezaron en la pausa no se cobran');
    assert.equal(resumed.body.data.nextBillingDate, day);
    assert.equal(resumed.body.data.pausedOn, null);

    const second = (await addService(contract.id, { name: 'Otro', subtotal: '50', currencyCode: 'COP', billingCycle: 'monthly' })).data;
    const ended = await api('post', `/contracts/${contract.id}/status`).send({ status: 'ended' });
    assert.equal(ended.status, 200);
    for (const id of [service.id, second.id]) {
      const row = (await api('get', `/recurring-services/${id}`)).body.data;
      assert.equal(row.status, 'ended');
      assert.equal(row.endedOn, day);
      assert.equal(row.nextBillingDate, null);
    }
    assert.equal((await api('patch', `/recurring-services/${service.id}`).send({ subtotal: '1' })).status, 409);
    assert.equal((await api('patch', `/recurring-services/${service.id}`).send({ notes: 'Cerrado' })).status, 200);
  });

  it('MRR y ARR: activos de contratos activos ya iniciados, por moneda y en moneda base con la última tasa', async () => {
    const baseline = (await api('get', '/contracts/mrr')).body.data;
    await ExchangeRate.create({ companyId: nexoon.id, currencyCode: 'USD', baseCurrency: 'COP', rate: '4000', effectiveDate: addDays(day, -2), notes: 'prueba-mrr' });

    const contract = await activeContract();
    await addService(contract.id, { subtotal: '1500000', currencyCode: 'COP', billingCycle: 'monthly' });
    await addService(contract.id, { name: 'Dominio', subtotal: '1200000', currencyCode: 'COP', billingCycle: 'annual' }); // 100.000/mes
    await addService(contract.id, { name: 'Hosting', subtotal: '300', currencyCode: 'USD', billingCycle: 'quarterly' }); // 100 USD/mes
    await addService(contract.id, { name: 'SaaS', subtotal: '90', currencyCode: 'EUR', billingCycle: 'monthly' }); // sin tasa
    const { data: paused } = await addService(contract.id, { name: 'Pausado', subtotal: '999', currencyCode: 'COP', billingCycle: 'monthly' });
    await api('post', `/recurring-services/${paused.id}/status`).send({ status: 'paused' });
    await addService(contract.id, { name: 'Futuro', subtotal: '999', currencyCode: 'COP', billingCycle: 'monthly', startDate: addDays(day, 10) });
    const draftClient = await Client.create({ companyId: nexoon.id, type: 'company', name: 'Borrador', status: 'client' });
    createdClients.push(draftClient.id);
    const draft = await api('post', '/contracts').send({ clientId: draftClient.id, title: 'Sin activar', type: 'support', startDate: '2026-01-01' });
    await addService(draft.body.data.id, { name: 'De borrador', subtotal: '999', currencyCode: 'COP', billingCycle: 'monthly' });

    const res = await api('get', '/contracts/mrr', 'pm');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const data = res.body.data;
    const row = (d, code) => d.byCurrency.find((r) => r.currencyCode === code) ?? { mrr: '0', services: 0 };
    assert.equal(Number(row(data, 'COP').mrr) - Number(row(baseline, 'COP').mrr), 1600000);
    assert.equal(row(data, 'COP').services - row(baseline, 'COP').services, 2);
    assert.equal(Number(row(data, 'USD').mrr) - Number(row(baseline, 'USD').mrr), 100);
    assert.equal(row(data, 'USD').rate, '4000.000000');
    assert.equal(row(data, 'USD').rateDate, addDays(day, -2));
    assert.equal(row(data, 'EUR').mrrBase, null);
    assert.ok(data.missingRates.includes('EUR'));
    // USD a la tasa registrada; el total en COP suma solo las monedas con tasa (EUR no).
    assert.equal(Number(row(data, 'USD').mrrBase), Number(row(data, 'USD').mrr) * 4000);
    const expectedTotal = data.byCurrency.filter((r) => r.mrrBase !== null).reduce((sum, r) => sum + Number(r.mrrBase), 0);
    assert.equal(Number(data.total.mrr), expectedTotal);
    assert.equal(Number(row(data, 'COP').mrrBase), Number(row(data, 'COP').mrr));
    assert.equal(data.total.arr, (Number(data.total.mrr) * 12).toFixed(2));
    assert.equal(data.baseCurrency, 'COP');
  });
});
