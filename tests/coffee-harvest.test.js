'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

/**
 * NexCoffe, cosecha e ingresos (Fase 35): recolectores, precio del kilo,
 * pesajes, pago semanal (planillas), bodega de café seco, ventas por kilo,
 * arroba o carga, ganancia y su efecto en las cuentas de Nexoon (mueve el
 * saldo y el flujo de caja, no la utilidad).
 */
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const {
  sequelize,
  AuditLog,
  CoffeeDryBatch,
  CoffeeInvestment,
  CoffeeLot,
  CoffeePayroll,
  CoffeePicker,
  CoffeePickingPrice,
  CoffeeSale,
  CoffeeWeighing,
  Company,
  FinancialAccount,
} = require('../src/api/models');
const { todayIn, addDays } = require('../src/utils/dates');
const { weekStartOf } = require('../src/services/coffee-money.helpers');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const tracked = [];
const tokens = {};
const ids = { accounts: [] };
let nexoon;
let today;
let week; // lunes de hace dos semanas: todos sus días son pasados

async function loginAs(role, key) {
  const entry = await createTestUser({ role });
  tracked.push(entry);
  tokens[key] = (await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password })).body.data.accessToken;
}
const api = (method, url, who = 'super') => request(app)[method](`/api/v1${url}`).set('Authorization', `Bearer ${tokens[who]}`);
const unique = () => randomUUID().slice(0, 6);

async function newAccount(extra = {}) {
  const account = await FinancialAccount.create({ companyId: nexoon.id, name: `Cuenta cosecha ${unique()}`, type: 'bank', currencyCode: 'COP', openingBalance: '5000000.00', openingDate: addDays(today, -90), ...extra });
  ids.accounts.push(account.id);
  return account;
}
async function newPicker(name = `Recolector ${unique()}`) {
  const res = await api('post', '/coffee/pickers').send({ name });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}
async function weigh(body) {
  const res = await api('post', '/coffee/weighings').send(body);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}
const balanceOf = async (accountId) => (await api('get', '/financial-accounts/balances')).body.data.accounts.find((a) => a.id === accountId)?.balance;
const summary = async () => (await api('get', `/finance/summary?dateFrom=${addDays(today, -30)}&dateTo=${today}`)).body.data;
const cents = (v) => BigInt(Math.round(Number(v) * 100));

async function wipe() {
  const tables = [CoffeeSale, CoffeeDryBatch, CoffeeWeighing, CoffeePayroll, CoffeePickingPrice, CoffeePicker];
  const entityIds = [];
  for (const model of tables) entityIds.push(...(await model.findAll({ where: { companyId: nexoon.id }, attributes: ['id'] })).map((r) => r.id));
  if (entityIds.length) await AuditLog.destroy({ where: { entityId: entityIds } });
  await CoffeeSale.destroy({ where: { companyId: nexoon.id, kind: 'reversal' } });
  await CoffeeSale.destroy({ where: { companyId: nexoon.id } });
  await CoffeeDryBatch.destroy({ where: { companyId: nexoon.id } });
  await CoffeeWeighing.destroy({ where: { companyId: nexoon.id } });
  await CoffeePayroll.destroy({ where: { companyId: nexoon.id, kind: 'reversal' } });
  await CoffeePayroll.destroy({ where: { companyId: nexoon.id } });
  await CoffeePickingPrice.destroy({ where: { companyId: nexoon.id } });
  await CoffeePicker.destroy({ where: { companyId: nexoon.id } });
}

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  today = todayIn(nexoon.timezone);
  week = weekStartOf(addDays(today, -14));
  await wipe();
  await loginAs('superadmin', 'super');
  await loginAs('finance', 'fin');
});

after(async () => {
  await wipe();
  await CoffeeInvestment.destroy({ where: { companyId: nexoon.id, financialAccountId: ids.accounts } });
  await CoffeeLot.destroy({ where: { companyId: nexoon.id } });
  await FinancialAccount.destroy({ where: { id: ids.accounts } });
  await removeTestUsers(tracked);
  await sequelize.close();
});

describe('Permisos', () => {
  it('ningún rol base entra a la cosecha ni a las ventas', async () => {
    for (const [method, url] of [
      ['get', '/coffee/pickers'],
      ['post', '/coffee/pickers'],
      ['get', '/coffee/harvest/week'],
      ['post', '/coffee/weighings'],
      ['post', '/coffee/payrolls'],
      ['get', '/coffee/stock'],
      ['post', '/coffee/sales'],
    ]) {
      assert.equal((await api(method, url, 'fin').send({})).status, 403, `${method} ${url}`);
    }
    assert.equal((await request(app).get('/api/v1/coffee/harvest/week')).status, 401);
  });
});

describe('Recolectores y precio del kilo', () => {
  it('no repite nombres y no borra a quien ya tiene pesajes', async () => {
    const picker = await newPicker('Recolector Único');
    const dup = await api('post', '/coffee/pickers').send({ name: 'Recolector Único' });
    assert.equal(dup.status, 422);
    assert.match(JSON.stringify(dup.body), /Ya hay un recolector/);
    const solo = await newPicker();
    assert.equal((await api('delete', `/coffee/pickers/${solo.id}`)).status, 200);
    assert.equal(picker.name, 'Recolector Único');
  });

  it('el precio vigente es el último desde una fecha y no se repite la fecha', async () => {
    assert.equal((await api('post', '/coffee/picking-prices').send({ effectiveFrom: addDays(week, -30), pricePerKg: '900' })).status, 201);
    assert.equal((await api('post', '/coffee/picking-prices').send({ effectiveFrom: week, pricePerKg: '1000' })).status, 201);
    const dup = await api('post', '/coffee/picking-prices').send({ effectiveFrom: week, pricePerKg: '1100' });
    assert.equal(dup.status, 422);
    const list = (await api('get', '/coffee/picking-prices')).body.data;
    assert.equal(list.current.pricePerKg, '1000.00');
    assert.equal(list.rows.length, 2);
  });
});

describe('Pesajes, semana y pago', () => {
  let ana;
  let beto;
  let account;
  let payroll;

  it('cada pesaje toma el precio de su fecha y la semana suma por día', async () => {
    ana = await newPicker('Ana Cosecha');
    beto = await newPicker('Beto Cosecha');
    const old = await weigh({ pickerId: ana.id, weighDate: addDays(week, -1), kilos: '10' });
    assert.equal(old.pricePerKg, '900.00');
    assert.equal(old.amount, '9000.00');

    const noon = await weigh({ pickerId: ana.id, weighDate: week, slot: 'midday', kilos: '25.5' });
    await weigh({ pickerId: ana.id, weighDate: week, slot: 'evening', kilos: '30' });
    await weigh({ pickerId: beto.id, weighDate: addDays(week, 1), slot: 'midday', kilos: '40' });
    await weigh({ pickerId: beto.id, weighDate: addDays(week, 2), slot: 'evening', kilos: '12.25', pricePerKg: '1200' });
    assert.equal(noon.amount, '25500.00');

    const res = await api('get', `/coffee/harvest/week?weekStart=${addDays(week, 3)}`);
    assert.equal(res.status, 200);
    const data = res.body.data;
    assert.equal(data.weekStart, week);
    assert.equal(data.weekEnd, addDays(week, 6));
    const anaRow = data.pickers.find((p) => p.picker.id === ana.id);
    assert.equal(anaRow.days[week], '55.50');
    assert.equal(anaRow.kilos, '55.50');
    assert.equal(anaRow.unpaidAmount, '55500.00');
    const betoRow = data.pickers.find((p) => p.picker.id === beto.id);
    assert.equal(betoRow.amount, '54700.00'); // 40 × 1000 + 12,25 × 1200
    assert.equal(data.totals.kilos, '107.75');
    assert.equal(data.totals.unpaidAmount, '110200.00');
  });

  it('valida kilos, fecha futura y recolector inactivo', async () => {
    assert.equal((await api('post', '/coffee/weighings').send({ pickerId: ana.id, kilos: '0' })).status, 422);
    assert.equal((await api('post', '/coffee/weighings').send({ pickerId: ana.id, kilos: '5', weighDate: addDays(today, 1) })).status, 422);
    const off = await newPicker();
    await api('patch', `/coffee/pickers/${off.id}`).send({ isActive: false });
    assert.equal((await api('post', '/coffee/weighings').send({ pickerId: off.id, kilos: '5' })).status, 422);
  });

  it('paga la semana desde una cuenta: baja el saldo y el flujo, no la utilidad', async () => {
    account = await newAccount();
    const before = await balanceOf(account.id);
    const sumBefore = await summary();
    const res = await api('post', '/coffee/payrolls').send({ weekStart: addDays(week, 4), fundingSource: 'account', financialAccountId: account.id });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    payroll = res.body.data;
    assert.match(payroll.code, /^PLA-\d{4,}$/);
    assert.equal(payroll.weekStart, week);
    assert.equal(payroll.amount, '110200.00');
    assert.equal(payroll.kilos, '107.75');
    assert.equal(payroll.pickers, 2);
    assert.deepEqual(payroll.breakdown.map((l) => [l.name, l.amount]), [['Ana Cosecha', '55500.00'], ['Beto Cosecha', '54700.00']]);

    assert.equal(cents(before) - cents(await balanceOf(account.id)), 11020000n);
    const sumAfter = await summary();
    assert.equal(cents(sumBefore.netCashFlow) - cents(sumAfter.netCashFlow), 11020000n);
    assert.equal(sumAfter.profit, sumBefore.profit);

    const again = await api('post', '/coffee/payrolls').send({ weekStart: week, fundingSource: 'own' });
    assert.equal(again.status, 409, 'ya no quedan pesajes sin pagar');
    const week2 = (await api('get', `/coffee/harvest/week?weekStart=${week}`)).body.data;
    assert.equal(week2.totals.unpaidAmount, '0.00');
    assert.equal(week2.totals.paidAmount, '110200.00');

    const rows = (await api('get', `/financial-accounts/${account.id}/movements`)).body.data.movements;
    assert.ok(rows.some((m) => m.source === 'coffee_payroll'), 'aparece en los movimientos de la cuenta');
  });

  it('un pesaje pagado no se edita; préstamo exige nota', async () => {
    const paid = (await api('get', `/coffee/weighings?dateFrom=${week}&dateTo=${addDays(week, 6)}&paid=true`)).body.data.rows[0];
    assert.equal((await api('patch', `/coffee/weighings/${paid.id}`).send({ kilos: '1' })).status, 409);
    assert.equal((await api('delete', `/coffee/weighings/${paid.id}`)).status, 409);
    await weigh({ pickerId: ana.id, weighDate: addDays(week, 5), kilos: '3' });
    const loan = await api('post', '/coffee/payrolls').send({ weekStart: week, fundingSource: 'loan' });
    assert.equal(loan.status, 422);
    assert.match(JSON.stringify(loan.body), /préstamo/);
  });

  it('anular la planilla devuelve el saldo y deja los pesajes por pagar', async () => {
    const before = await balanceOf(account.id);
    const res = await api('post', `/coffee/payrolls/${payroll.id}/void`).send({ reason: 'Se pagó mal el total' });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.status, 'void');
    assert.equal(cents(await balanceOf(account.id)) - cents(before), 11020000n);
    const data = (await api('get', `/coffee/harvest/week?weekStart=${week}`)).body.data;
    assert.equal(data.totals.unpaidAmount, '113200.00');
    assert.equal((await api('post', `/coffee/payrolls/${payroll.id}/void`).send({ reason: 'Otra vez anular' })).status, 409);

    // Se vuelve a pagar con dinero propio, solo Ana.
    const own = await api('post', '/coffee/payrolls').send({ weekStart: week, fundingSource: 'own', pickerIds: [ana.id] });
    assert.equal(own.status, 201);
    assert.equal(own.body.data.amount, '58500.00');
    assert.equal(own.body.data.account, null);
  });
});

describe('Bodega, ventas y ganancia', () => {
  let account;
  let sale;

  it('las entradas suman la bodega y dan el rendimiento', async () => {
    const res = await api('post', '/coffee/dry-batches').send({ kilos: '250', cherryKilos: '1250', producedOn: addDays(today, -3) });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.match(res.body.data.code, /^SEC-\d{4,}$/);
    assert.equal(res.body.data.cherryPerDryKilo, '5.00');
    const stock = (await api('get', '/coffee/stock')).body.data;
    assert.equal(stock.kilos, '250.000');
    assert.equal(stock.arrobas, '20.00');
    assert.equal(stock.cargas, '2.00');
  });

  it('vende por arroba o carga al centavo y no vende más de lo que hay', async () => {
    account = await newAccount();
    const before = await balanceOf(account.id);
    const sumBefore = await summary();
    const res = await api('post', '/coffee/sales').send({
      buyer: 'Cooperativa',
      quantity: '1.5',
      quantityUnit: 'carga',
      priceUnit: 'arroba',
      unitPrice: '200000',
      deductions: '15000',
      deductionNote: 'Humedad',
      destination: 'account',
      financialAccountId: account.id,
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    sale = res.body.data;
    assert.match(sale.code, /^VCF-\d{4,}$/);
    assert.equal(sale.kilos, '187.500');
    assert.equal(sale.grossAmount, '3000000.00'); // 15 @ × 200.000
    assert.equal(sale.amount, '2985000.00');
    assert.equal(sale.pricePerArroba, '200000.00');
    assert.equal(cents(await balanceOf(account.id)) - cents(before), 298500000n);
    const sumAfter = await summary();
    assert.equal(cents(sumAfter.netCashFlow) - cents(sumBefore.netCashFlow), 298500000n);
    assert.equal(sumAfter.profit, sumBefore.profit, 'no es ingreso de Nexoon');

    const tooMuch = await api('post', '/coffee/sales').send({ buyer: 'Otro comprador', quantity: '6', quantityUnit: 'arroba', unitPrice: '200000', destination: 'cash' });
    assert.equal(tooMuch.status, 422);
    assert.match(JSON.stringify(tooMuch.body), /En bodega hay 62\.5/);

    const byKilo = await api('post', '/coffee/sales').send({ buyer: 'Vecino', quantity: '12.5', quantityUnit: 'kg', priceUnit: 'carga', unitPrice: '2000000', destination: 'cash' });
    assert.equal(byKilo.status, 201);
    assert.equal(byKilo.body.data.grossAmount, '200000.00');
    assert.equal((await api('get', '/coffee/stock')).body.data.kilos, '50.000');
  });

  it('no borra una entrada cuyo café ya se vendió', async () => {
    const batch = (await api('get', '/coffee/dry-batches')).body.data[0];
    assert.equal((await api('delete', `/coffee/dry-batches/${batch.id}`)).status, 409);
  });

  it('el panel muestra la ganancia: ventas − (inversiones + recolección)', async () => {
    const harvest = (await api('get', '/coffee/panel')).body.data.harvest;
    assert.equal(harvest.totals.sales, '3185000.00');
    assert.equal(harvest.totals.picking, '122200.00'); // todos los pesajes, pagados o no
    assert.equal(harvest.totals.owedToPickers, '63700.00'); // Beto y el pesaje de Ana de la semana anterior
    const expected = cents(harvest.totals.sales) - cents(harvest.totals.investments) - cents(harvest.totals.picking);
    assert.equal(cents(harvest.totals.profit), expected);
    assert.ok(harvest.totals.costPerArroba);
  });

  it('anular la venta devuelve el café a la bodega y el saldo', async () => {
    const before = await balanceOf(account.id);
    const res = await api('post', `/coffee/sales/${sale.id}/void`).send({ reason: 'El comprador devolvió' });
    assert.equal(res.status, 200);
    assert.equal(cents(before) - cents(await balanceOf(account.id)), 298500000n);
    assert.equal((await api('get', '/coffee/stock')).body.data.kilos, '237.500');
    const list = (await api('get', '/coffee/sales?includeReversals=true')).body;
    assert.ok(list.data.some((s) => s.kind === 'reversal'));
  });

  it('una cuenta con planillas o ventas ya tiene movimientos', async () => {
    const res = await api('patch', `/financial-accounts/${account.id}`).send({ openingBalance: '1.00' });
    assert.equal(res.status, 409, JSON.stringify(res.body));
  });
});
