'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

/**
 * Reporte de gastos personales (Fase 31, tarea 31.3): por mes, categoría,
 * cuenta o cada retiro; sin anulados; solo con reports.financial y
 * finance.personal; se exporta como los demás reportes.
 */
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const { sequelize, AuditLog, Category, Company, FinancialAccount, OwnerWithdrawal } = require('../src/api/models');
const { todayIn, addDays } = require('../src/utils/dates');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const tracked = [];
const tokens = {};
const accounts = [];
let nexoon;
let today;
let moto;
let food;
let cash;
let bank;

async function loginAs(role, key) {
  const entry = await createTestUser({ role });
  tracked.push(entry);
  tokens[key] = (await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password })).body.data.accessToken;
}
const api = (method, url, who = 'super') => request(app)[method](`/api/v1${url}`).set('Authorization', `Bearer ${tokens[who]}`);
const report = async (query = '', who = 'super') => {
  const res = await api('get', `/reports/personal-expenses${query}`, who);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.data;
};

async function withdraw(account, category, amount, date, description = 'Gasto') {
  const res = await api('post', '/owner-withdrawals').send({ financialAccountId: account.id, categoryId: category.id, amount, withdrawalDate: date, description });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  today = todayIn(nexoon.timezone);
  await loginAs('superadmin', 'super');
  await loginAs('finance', 'fin');
  await loginAs('admin', 'admin');
  moto = await Category.findOne({ where: { companyId: nexoon.id, type: 'personal', name: 'Moto y vehículo' } });
  food = await Category.findOne({ where: { companyId: nexoon.id, type: 'personal', name: 'Alimentación' } });
  const suffix = randomUUID().slice(0, 6);
  cash = await FinancialAccount.create({ companyId: nexoon.id, name: `Efectivo reporte ${suffix}`, type: 'cash', currencyCode: 'COP', openingBalance: '5000000', openingDate: addDays(today, -90) });
  bank = await FinancialAccount.create({ companyId: nexoon.id, name: `Banco reporte ${suffix}`, type: 'bank', currencyCode: 'COP', openingBalance: '5000000', openingDate: addDays(today, -90) });
  accounts.push(cash.id, bank.id);
});

after(async () => {
  const rows = await OwnerWithdrawal.findAll({ where: { financialAccountId: accounts }, attributes: ['id'] });
  await AuditLog.destroy({ where: { entityId: rows.map((r) => r.id) } });
  await OwnerWithdrawal.destroy({ where: { financialAccountId: accounts, kind: 'reversal' } });
  await OwnerWithdrawal.destroy({ where: { financialAccountId: accounts } });
  await FinancialAccount.destroy({ where: { id: accounts } });
  await removeTestUsers(tracked);
  await sequelize.close();
});

describe('Reporte de gastos personales', () => {
  it('solo con reports.financial y finance.personal; aparece en el catálogo de quien lo puede abrir', async () => {
    assert.equal((await api('get', '/reports/personal-expenses', 'fin')).status, 403);
    assert.equal((await api('get', '/reports/personal-expenses', 'admin')).status, 403);
    const fin = (await api('get', '/reports', 'fin')).body.data.map((r) => r.key);
    assert.ok(!fin.includes('personal-expenses'));
    const sup = (await api('get', '/reports', 'super')).body.data.map((r) => r.key);
    assert.ok(sup.includes('personal-expenses'));
  });

  it('por mes, categoría y cuenta, sin los anulados; con filtros de categoría y cuenta', async () => {
    const from = addDays(today, -40);
    const q = `?dateFrom=${from}&dateTo=${today}&accountId=`;
    await withdraw(cash, moto, '350000', addDays(today, -35), 'Coraza');
    await withdraw(cash, food, '45000', today, 'Almuerzo');
    await withdraw(bank, moto, '100000', today, 'Llantas');
    const voided = await withdraw(bank, food, '999999', today, 'Error');
    assert.equal((await api('post', `/owner-withdrawals/${voided.id}/void`).send({ reason: 'Registrado por error' })).status, 200);

    const byCash = await report(`${q}${cash.id}`);
    assert.equal(byCash.totals.amount, '395000.00');
    assert.equal(byCash.totals.count, 2);
    assert.ok(byCash.rows.every((r) => r.group.length === 7), 'cada fila es un mes');
    assert.ok(byCash.rows.length >= 2);

    const byCategory = await report(`?dateFrom=${from}&dateTo=${today}&accountId=${bank.id}&groupBy=category`);
    assert.deepEqual(byCategory.rows.map((r) => [r.group, r.amount, r.share]), [['Moto y vehículo', '100000.00', '1.0000']], 'el anulado no cuenta');

    const byAccount = await report(`?dateFrom=${from}&dateTo=${today}&categoryId=${moto.id}&groupBy=account`);
    const mine = byAccount.rows.filter((r) => r.group === cash.name || r.group === bank.name);
    assert.deepEqual(mine.map((r) => [r.group, r.amount]).sort(), [[bank.name, '100000.00'], [cash.name, '350000.00']].sort());
  });

  it('cada retiro: fecha, código, descripción, categoría, cuenta y monto', async () => {
    const detail = await report(`?dateFrom=${addDays(today, -40)}&dateTo=${today}&accountId=${cash.id}&groupBy=detail`);
    assert.deepEqual(detail.rows.map((r) => r.description), ['Almuerzo', 'Coraza']);
    assert.match(detail.rows[0].code, /^RET-/);
    assert.equal(detail.rows[0].category, 'Alimentación');
    assert.equal(detail.rows[0].account, cash.name);
    assert.equal(detail.totals.amountBase, '395000.00');
    assert.ok(detail.columns.some((c) => c.key === 'amount' && c.currencyKey === 'currencyCode'));
  });

  it('se exporta a Excel y PDF y rechaza filtros que no admite', async () => {
    const xlsx = await api('get', `/reports/personal-expenses/export?format=xlsx&accountId=${cash.id}`);
    assert.equal(xlsx.status, 200);
    assert.match(xlsx.headers['content-type'], /spreadsheet/);
    const pdf = await api('get', `/reports/personal-expenses/export?format=pdf&accountId=${cash.id}&groupBy=detail`);
    assert.equal(pdf.status, 200);
    assert.match(pdf.headers['content-type'], /pdf/);
    assert.equal((await api('get', `/reports/personal-expenses?clientId=${randomUUID()}`)).status, 422);
    assert.equal((await api('get', '/reports/personal-expenses?groupBy=project')).status, 422);
  });
});
