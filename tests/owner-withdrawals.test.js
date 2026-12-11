'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

/**
 * Gastos personales: retiros del dueño (Fase 31, tarea 31.1).
 * Bajan el saldo y el flujo de caja sin tocar la utilidad; el detalle es
 * privado (finance.personal); anular crea un compensatorio.
 */
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Op } = require('sequelize');
const request = require('supertest');

const app = require('../src/app');
const { sequelize, AuditLog, Category, Company, FinancialAccount, OwnerWithdrawal, ExchangeRate } = require('../src/api/models');
const { todayIn, addDays } = require('../src/utils/dates');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const tracked = [];
const tokens = {};
const ids = { accounts: [] };
let nexoon;
let today;
let personal;
let expenseCategory;

async function loginAs(role, key) {
  const entry = await createTestUser({ role });
  tracked.push(entry);
  tokens[key] = (await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password })).body.data.accessToken;
}
const api = (method, url, who) => request(app)[method](`/api/v1${url}`).set('Authorization', `Bearer ${tokens[who]}`);
const unique = () => randomUUID().slice(0, 6);

async function newAccount(extra = {}) {
  const account = await FinancialAccount.create({ companyId: nexoon.id, name: `Efectivo retiros ${unique()}`, type: 'cash', currencyCode: 'COP', openingBalance: '900000.00', openingDate: addDays(today, -40), ...extra });
  ids.accounts.push(account.id);
  return account;
}
const balanceOf = async (accountId, date) => {
  const res = await api('get', `/financial-accounts/balances${date ? `?date=${date}` : ''}`, 'super');
  return res.body.data.accounts.find((a) => a.id === accountId)?.balance;
};

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  today = todayIn(nexoon.timezone);
  await loginAs('superadmin', 'super');
  await loginAs('finance', 'fin');
  await loginAs('admin', 'admin');
  personal = await Category.findOne({ where: { companyId: nexoon.id, type: 'personal', name: 'Moto y vehículo' } });
  expenseCategory = await Category.findOne({ where: { companyId: nexoon.id, type: 'expense' } });
});

after(async () => {
  const rows = await OwnerWithdrawal.findAll({ where: { financialAccountId: ids.accounts }, attributes: ['id'] });
  await AuditLog.destroy({ where: { entityType: 'owner_withdrawal', entityId: rows.map((r) => r.id) } });
  await OwnerWithdrawal.destroy({ where: { financialAccountId: ids.accounts, kind: 'reversal' } });
  await OwnerWithdrawal.destroy({ where: { financialAccountId: ids.accounts } });
  await ExchangeRate.destroy({ where: { companyId: nexoon.id, currencyCode: 'EUR', rate: '4321.000000' } });
  await FinancialAccount.destroy({ where: { id: ids.accounts } });
  await removeTestUsers(tracked);
  await sequelize.close();
});

describe('Catálogo y permisos', () => {
  it('existen las categorías personales iniciales y el permiso finance.personal', async () => {
    const names = (await Category.findAll({ where: { companyId: nexoon.id, type: 'personal' } })).map((c) => c.name);
    for (const name of ['Transporte', 'Alimentación', 'Moto y vehículo', 'Compras personales', 'Salud', 'Hogar', 'Otros gastos personales']) assert.ok(names.includes(name), name);
    const sup = await api('get', '/lookups/finance', 'super');
    assert.ok(sup.body.data.personalCategories.some((c) => c.name === 'Moto y vehículo'));
    const fin = await api('get', '/lookups/finance', 'fin');
    assert.equal(fin.body.data.personalCategories, undefined, 'Finanzas no ve las categorías personales');
  });

  it('solo con finance.personal (ni Finanzas ni Administrador por defecto)', async () => {
    const account = await newAccount();
    const body = { financialAccountId: account.id, categoryId: personal.id, amount: '1000', description: 'Prueba' };
    for (const who of ['fin', 'admin']) {
      assert.equal((await api('get', '/owner-withdrawals', who)).status, 403, who);
      assert.equal((await api('post', '/owner-withdrawals', who).send(body)).status, 403, who);
    }
    assert.equal((await request(app).get('/api/v1/owner-withdrawals')).status, 401);
  });
});

describe('Registrar', () => {
  it('valida cuenta, categoría personal, fecha y monto', async () => {
    const account = await newAccount();
    const ok = { financialAccountId: account.id, categoryId: personal.id, amount: '50000', description: 'Gasolina' };
    const cases = [
      [{ ...ok, categoryId: expenseCategory.id }, /categoría de gasto personal/],
      [{ ...ok, withdrawalDate: addDays(today, 1) }, /futura/],
      [{ ...ok, withdrawalDate: addDays(today, -41) }, /anterior al saldo inicial/],
      [{ ...ok, amount: '0' }, /mayor que cero/],
      [{ ...ok, amount: '10.555' }, /2 decimales/],
      [{ ...ok, description: '' }, /descripción|gastó/],
      [{ ...ok, financialAccountId: randomUUID() }, /no existe/],
    ];
    for (const [body, message] of cases) {
      const res = await api('post', '/owner-withdrawals', 'super').send(body);
      assert.equal(res.status, 422, JSON.stringify(body));
      assert.match(JSON.stringify(res.body), message);
    }
    const inactive = await newAccount({ isActive: false });
    assert.equal((await api('post', '/owner-withdrawals', 'super').send({ ...ok, financialAccountId: inactive.id })).status, 422);
    assert.equal(await OwnerWithdrawal.count({ where: { financialAccountId: account.id } }), 0, 'lo rechazado no guarda nada');
  });

  it('baja el saldo y el flujo de caja, pero no la utilidad', async () => {
    const account = await newAccount();
    const date = addDays(today, -5);
    const summaryBefore = (await api('get', `/finance/summary?dateFrom=${addDays(today, -30)}&dateTo=${today}`, 'super')).body.data;

    const res = await api('post', '/owner-withdrawals', 'super').send({ financialAccountId: account.id, categoryId: personal.id, amount: '500000', withdrawalDate: date, description: 'Coraza de la moto' });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const w = res.body.data;
    assert.match(w.code, /^RET-\d{4,}$/);
    assert.deepEqual([w.amount, w.amountBase, w.exchangeRate, w.currencyCode, w.status, w.category.name], ['500000.00', '500000.00', '1.000000', 'COP', 'confirmed', 'Moto y vehículo']);
    assert.deepEqual(w.warnings, []);

    assert.equal(await balanceOf(account.id), '400000.00');
    assert.equal(await balanceOf(account.id, addDays(date, -1)), '900000.00', 'antes de la fecha no cambia');

    const summaryAfter = (await api('get', `/finance/summary?dateFrom=${addDays(today, -30)}&dateTo=${today}`, 'super')).body.data;
    assert.equal(summaryAfter.profit, summaryBefore.profit, 'la utilidad no cambia');
    assert.equal(summaryAfter.incurred.subtotal, summaryBefore.incurred.subtotal, 'no es gasto del negocio');
    assert.equal(summaryAfter.paid, summaryBefore.paid, 'no es pago a proveedores');
    const diff = (a, b) => (BigInt(Math.round(Number(a) * 100)) - BigInt(Math.round(Number(b) * 100))).toString();
    assert.equal(diff(summaryAfter.withdrawals, summaryBefore.withdrawals), '50000000', '+500.000,00 en retiros');
    assert.equal(diff(summaryBefore.netCashFlow, summaryAfter.netCashFlow), '50000000', 'el flujo neto baja lo mismo');
    const month = summaryAfter.months.find((m) => m.month === date.slice(0, 7));
    assert.ok(Number(month.withdrawals) >= 500000);

    const audit = await AuditLog.findOne({ where: { entityType: 'owner_withdrawal', entityId: w.id, action: 'owner_withdrawal.created' } });
    assert.equal(audit.newValues.description, 'Coraza de la moto');
  });

  it('avisa (sin impedirlo) si la cuenta queda en negativo', async () => {
    const account = await newAccount({ openingBalance: '100000.00' });
    const res = await api('post', '/owner-withdrawals', 'super').send({ financialAccountId: account.id, categoryId: personal.id, amount: '150000', description: 'Repuestos' });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.warnings[0].code, 'NEGATIVE_BALANCE');
    assert.equal(res.body.data.warnings[0].balance, '-50000.00');
    assert.equal(await balanceOf(account.id), '-50000.00');
  });

  it('en otra moneda guarda la tasa (registrada o escrita) y el valor en moneda base', async () => {
    const account = await newAccount({ currencyCode: 'EUR', openingBalance: '100.00' });
    const body = { financialAccountId: account.id, categoryId: personal.id, amount: '10', description: 'Almuerzo de viaje' };
    const noRate = await api('post', '/owner-withdrawals', 'super').send(body);
    assert.equal(noRate.status, 422);
    assert.match(JSON.stringify(noRate.body), /No hay una tasa de EUR/);
    const manual = await api('post', '/owner-withdrawals', 'super').send({ ...body, exchangeRate: '4500' });
    assert.equal(manual.status, 201, JSON.stringify(manual.body));
    assert.deepEqual([manual.body.data.currencyCode, manual.body.data.exchangeRate, manual.body.data.amountBase], ['EUR', '4500.000000', '45000.00']);
  });
});

describe('Privacidad, listado y anulación', () => {
  it('el extracto muestra «Retiro del dueño»; el detalle solo con finance.personal', async () => {
    const account = await newAccount();
    const w = (await api('post', '/owner-withdrawals', 'super').send({ financialAccountId: account.id, categoryId: personal.id, amount: '20000', description: 'Bajada al pueblo' })).body.data;
    const owner = (await api('get', `/financial-accounts/${account.id}/movements`, 'super')).body.data.movements.find((m) => m.id === w.id);
    assert.deepEqual([owner.source, owner.counterparty, owner.reference, owner.amount, owner.code], ['withdrawal', 'Retiro del dueño', 'Bajada al pueblo', '-20000.00', w.code]);
    const fin = (await api('get', `/financial-accounts/${account.id}/movements`, 'fin')).body.data.movements.find((m) => m.id === w.id);
    assert.deepEqual([fin.counterparty, fin.reference, fin.amount], ['Retiro del dueño', null, '-20000.00'], 'Finanzas ve el movimiento, no en qué se gastó');

    // Auditoría: el Administrador (audit.read sin finance.personal) ve el registro con los valores ocultos.
    const adminAudit = await api('get', `/audit-logs/history/owner_withdrawal/${w.id}`, 'admin');
    assert.equal(adminAudit.status, 200);
    assert.equal(adminAudit.body.data.rows[0].newValues.description, '•••');
    assert.equal(adminAudit.body.data.rows[0].newValues.amount, '•••');
    const ownerAudit = await api('get', `/audit-logs/history/owner_withdrawal/${w.id}`, 'super');
    assert.equal(ownerAudit.body.data.rows[0].newValues.description, 'Bajada al pueblo');
    assert.equal((await api('get', `/audit-logs/history/owner_withdrawal/${w.id}`, 'fin')).status, 403);
  });

  it('lista con filtros y totales vigentes por categoría', async () => {
    const account = await newAccount();
    const transport = await Category.findOne({ where: { companyId: nexoon.id, type: 'personal', name: 'Transporte' } });
    const add = (categoryId, amount, description) => api('post', '/owner-withdrawals', 'super').send({ financialAccountId: account.id, categoryId, amount, description });
    await add(personal.id, '300000', 'Coraza');
    await add(transport.id, '20000', 'Bus');
    await add(transport.id, '30000', 'Taxi');
    const res = await api('get', `/owner-withdrawals?accountId=${account.id}`, 'super');
    assert.equal(res.status, 200);
    assert.equal(res.body.data.length, 3);
    const { totals } = res.body.meta;
    assert.deepEqual([totals.count, totals.amountBase], [3, '350000.00']);
    assert.deepEqual(totals.byCategory.map((c) => [c.name, c.amountBase, c.count]), [['Moto y vehículo', '300000.00', 1], ['Transporte', '50000.00', 2]]);
    const filtered = await api('get', `/owner-withdrawals?accountId=${account.id}&categoryId=${transport.id}&search=tax`, 'super');
    assert.deepEqual(filtered.body.data.map((r) => r.description), ['Taxi']);
  });

  it('anular no borra: crea un compensatorio hoy; los saldos pasados no cambian', async () => {
    const account = await newAccount();
    const date = addDays(today, -10);
    const w = (await api('post', '/owner-withdrawals', 'super').send({ financialAccountId: account.id, categoryId: personal.id, amount: '100000', withdrawalDate: date, description: 'Error de digitación' })).body.data;
    assert.equal((await api('post', `/owner-withdrawals/${w.id}/void`, 'super').send({ reason: 'no' })).status, 422, 'motivo muy corto');
    assert.equal((await api('post', `/owner-withdrawals/${w.id}/void`, 'fin').send({ reason: 'Me equivoqué' })).status, 403);

    const res = await api('post', `/owner-withdrawals/${w.id}/void`, 'super').send({ reason: 'Me equivoqué de monto' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.status, 'void');
    assert.equal(res.body.data.reversal.withdrawalDate, today);
    assert.equal((await api('post', `/owner-withdrawals/${w.id}/void`, 'super').send({ reason: 'Otra vez' })).status, 409);

    assert.equal(await balanceOf(account.id), '900000.00', 'hoy el saldo vuelve a estar completo');
    assert.equal(await balanceOf(account.id, addDays(date, 1)), '800000.00', 'el saldo de esa fecha pasada no cambia');
    assert.equal(await OwnerWithdrawal.count({ where: { financialAccountId: account.id } }), 2, 'original + compensatorio');

    const list = (await api('get', `/owner-withdrawals?accountId=${account.id}`, 'super')).body;
    assert.deepEqual(list.data.map((r) => r.status), ['void'], 'el compensatorio solo se lista si se pide');
    assert.equal(list.meta.totals.amountBase, '0.00', 'los anulados no suman');
    const reversals = (await api('get', `/owner-withdrawals?accountId=${account.id}&includeReversals=true`, 'super')).body.data;
    assert.ok(reversals.some((r) => r.kind === 'reversal' && r.code === w.code));
    assert.ok(await AuditLog.findOne({ where: { entityType: 'owner_withdrawal', entityId: w.id, action: 'owner_withdrawal.voided' } }));
  });
});

describe('Dashboard y reportes', () => {
  it('el Dashboard trae los retiros del mes y el flujo de caja los resta', async () => {
    const account = await newAccount();
    await api('post', '/owner-withdrawals', 'super').send({ financialAccountId: account.id, categoryId: personal.id, amount: '12345', description: 'Dashboard' });
    const res = await api('get', '/dashboard', 'super');
    assert.equal(res.status, 200);
    const { withdrawals, coffeeInvestments, coffeeSales, netCashFlow, received, paid } = res.body.data.finance;
    assert.ok(Number(withdrawals.current) >= 12345);
    // Fase 34: la inversión en NexCoffe desde cuentas de NexCore también resta.
    const expected = Math.round((Number(received.current) - Number(paid.current) - Number(withdrawals.current) - Number(coffeeInvestments.current) + Number(coffeeSales.current)) * 100);
    assert.equal(Math.round(Number(netCashFlow.current) * 100), expected);
  });

  it('el reporte de flujo de caja muestra la columna de retiros', async () => {
    const res = await api('get', `/reports/cashflow?dateFrom=${today.slice(0, 7)}-01&dateTo=${today}`, 'super');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(res.body.data.columns.some((c) => c.key === 'withdrawals' && c.label === 'Retiros del dueño'));
    assert.ok(Number(res.body.data.totals.withdrawals) > 0);
  });

  it('una cuenta con retiros sigue sin borrarse por error (los retiros la referencian)', async () => {
    const used = await OwnerWithdrawal.findOne({ where: { financialAccountId: { [Op.in]: ids.accounts } } });
    await assert.rejects(FinancialAccount.destroy({ where: { id: used.financialAccountId } }));
  });
});
