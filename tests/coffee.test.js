'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

/**
 * NexCoffe (Fase 34): lotes, inversiones con su origen de dinero, plan de
 * labores, panel y su efecto en las cuentas de Nexoon (baja el saldo y el
 * flujo de caja, no la utilidad).
 */
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const { sequelize, AuditLog, CoffeeCarePlan, CoffeeInvestment, CoffeeLot, Company, FinancialAccount } = require('../src/api/models');
const { todayIn, addDays, addMonths } = require('../src/utils/dates');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const tracked = [];
const tokens = {};
const ids = { accounts: [], lots: [] };
let nexoon;
let today;

async function loginAs(role, key) {
  const entry = await createTestUser({ role });
  tracked.push(entry);
  tokens[key] = (await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password })).body.data.accessToken;
}
const api = (method, url, who) => request(app)[method](`/api/v1${url}`).set('Authorization', `Bearer ${tokens[who]}`);
const unique = () => randomUUID().slice(0, 6);

async function newAccount(extra = {}) {
  const account = await FinancialAccount.create({ companyId: nexoon.id, name: `Cuenta café ${unique()}`, type: 'bank', currencyCode: 'COP', openingBalance: '2000000.00', openingDate: addDays(today, -60), ...extra });
  ids.accounts.push(account.id);
  return account;
}
async function newLot(extra = {}) {
  const res = await api('post', '/coffee/lots', 'super').send({ name: `Lote ${unique()}`, variety: 'Castillo', trees: 1000, plantedOn: addMonths(today, -11), ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  ids.lots.push(res.body.data.id);
  return res.body.data;
}
const invest = (body, who = 'super') => api('post', '/coffee/investments', who).send({ activityType: 'fertilizer', description: 'Abono', fundingSource: 'own', amount: '100000', ...body });
const balanceOf = async (accountId, date) => {
  const res = await api('get', `/financial-accounts/balances${date ? `?date=${date}` : ''}`, 'super');
  return res.body.data.accounts.find((a) => a.id === accountId)?.balance;
};
const cents = (v) => BigInt(Math.round(Number(v) * 100));

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  today = todayIn(nexoon.timezone);
  await loginAs('superadmin', 'super');
  await loginAs('finance', 'fin');
  await loginAs('admin', 'admin');
});

after(async () => {
  const investments = await CoffeeInvestment.findAll({ where: { companyId: nexoon.id }, attributes: ['id'] });
  const plans = await CoffeeCarePlan.findAll({ where: { companyId: nexoon.id }, attributes: ['id'] });
  await AuditLog.destroy({ where: { entityType: ['coffee_investment', 'coffee_lot', 'coffee_care_plan'], entityId: [...investments.map((r) => r.id), ...plans.map((r) => r.id), ...ids.lots] } });
  await CoffeeCarePlan.destroy({ where: { companyId: nexoon.id } });
  await CoffeeInvestment.destroy({ where: { companyId: nexoon.id, kind: 'reversal' } });
  await CoffeeInvestment.destroy({ where: { companyId: nexoon.id } });
  await CoffeeLot.destroy({ where: { companyId: nexoon.id } });
  await FinancialAccount.destroy({ where: { id: ids.accounts } });
  await removeTestUsers(tracked);
  await sequelize.close();
});

describe('Permisos', () => {
  it('ningún rol base tiene NexCoffe (solo el superadministrador)', async () => {
    for (const who of ['fin', 'admin']) {
      assert.equal((await api('get', '/coffee/panel', who)).status, 403, who);
      assert.equal((await api('get', '/coffee/lots', who)).status, 403, who);
      assert.equal((await api('post', '/coffee/lots', who).send({ name: 'X', variety: 'Castillo', trees: 1, plantedOn: today })).status, 403, who);
      assert.equal((await invest({}, who)).status, 403, who);
    }
    assert.equal((await request(app).get('/api/v1/coffee/panel')).status, 401);
  });
});

describe('Lotes', () => {
  it('registra el lote y calcula edad, etapa y primera cosecha', async () => {
    const lot = await newLot({ trees: 2500, areaHectares: '1.5', location: 'Vereda El Diviso' });
    assert.match(lot.code, /^LOT-\d{4,}$/);
    assert.deepEqual([lot.trees, lot.areaHectares, lot.firstHarvestMonths, lot.status], [2500, '1.5000', 24, 'active']);
    assert.equal(lot.age.months, 11);
    assert.equal(lot.age.stage, 'growing');
    assert.equal(lot.age.firstHarvestDate, addMonths(lot.plantedOn, 24));
    assert.ok(lot.age.progress > 40 && lot.age.progress < 50, `avance ${lot.age.progress}`);
    assert.deepEqual(lot.invested, { count: 0, direct: '0.00', farmShare: '0.00', total: '0.00', perTree: '0.00' });

    const flowering = await newLot({ plantedOn: addMonths(today, -19) });
    assert.equal(flowering.age.stage, 'flowering');
    const producing = await newLot({ plantedOn: addMonths(today, -30), firstHarvestMonths: 24 });
    assert.equal(producing.age.stage, 'producing');
    assert.equal(producing.age.daysToHarvest, 0);
  });

  it('valida los datos y no repite nombres', async () => {
    const lot = await newLot();
    const cases = [
      [{ name: 'Nuevo', variety: 'Castillo', trees: 0, plantedOn: today }, /árboles/],
      [{ name: 'Nuevo', variety: 'Castillo', trees: 10, plantedOn: addDays(today, 1) }, /futura/],
      [{ name: 'Nuevo', variety: 'Castillo', trees: 10, plantedOn: today, firstHarvestMonths: 3 }, /cosecha/],
      [{ name: 'Nuevo', variety: '', trees: 10, plantedOn: today }, /variedad/],
    ];
    for (const [body, message] of cases) {
      const res = await api('post', '/coffee/lots', 'super').send(body);
      assert.equal(res.status, 422, JSON.stringify(body));
      assert.match(JSON.stringify(res.body), message);
    }
    const dup = await api('post', '/coffee/lots', 'super').send({ name: lot.name, variety: 'Tabi', trees: 5, plantedOn: today });
    assert.equal(dup.status, 409);
  });

  it('se edita con auditoría y solo se elimina si no tiene historia', async () => {
    const lot = await newLot();
    const res = await api('patch', `/coffee/lots/${lot.id}`, 'super').send({ trees: 1100, notes: 'Resiembra de 100' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.trees, 1100);
    const log = await AuditLog.findOne({ where: { entityType: 'coffee_lot', entityId: lot.id, action: 'coffee_lot.updated' } });
    assert.deepEqual([log.oldValues.trees, log.newValues.trees], [1000, 1100]);

    await invest({ lotId: lot.id });
    assert.equal((await api('delete', `/coffee/lots/${lot.id}`, 'super')).status, 409, 'con inversiones no se elimina');
    const empty = await newLot();
    assert.equal((await api('delete', `/coffee/lots/${empty.id}`, 'super')).status, 200);
    assert.equal(await CoffeeLot.count({ where: { id: empty.id } }), 0);
  });
});

describe('Inversiones', () => {
  it('desde una cuenta de NexCore baja el saldo y el flujo de caja, no la utilidad', async () => {
    const account = await newAccount();
    const lot = await newLot();
    const date = addDays(today, -3);
    const period = `dateFrom=${addDays(today, -30)}&dateTo=${today}`;
    const before = (await api('get', `/finance/summary?${period}`, 'super')).body.data;

    const res = await invest({ lotId: lot.id, fundingSource: 'account', financialAccountId: account.id, amount: '350000', investmentDate: date, product: 'Producción 25-4-24', quantity: '5', unit: 'bag', description: 'Abono de mitad de año' });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const inv = res.body.data;
    assert.match(inv.code, /^CAF-\d{4,}$/);
    assert.deepEqual([inv.amount, inv.amountBase, inv.currencyCode, inv.quantity, inv.unit, inv.account.id, inv.lot.id], ['350000.00', '350000.00', 'COP', '5.000', 'bag', account.id, lot.id]);
    assert.deepEqual(inv.warnings, []);

    assert.equal(await balanceOf(account.id), '1650000.00');
    assert.equal(await balanceOf(account.id, addDays(date, -1)), '2000000.00');

    const after = (await api('get', `/finance/summary?${period}`, 'super')).body.data;
    assert.equal(after.profit, before.profit, 'la utilidad de Nexoon no cambia');
    assert.equal(after.incurred.subtotal, before.incurred.subtotal, 'no es gasto del negocio');
    assert.equal(after.withdrawals, before.withdrawals, 'no es un retiro personal');
    assert.equal(cents(after.coffeeInvestments) - cents(before.coffeeInvestments), 35000000n);
    assert.equal(cents(before.netCashFlow) - cents(after.netCashFlow), 35000000n);

    // Extracto: «Inversión NexCoffe»; Finanzas (sin coffee.read) no ve el detalle.
    const owner = (await api('get', `/financial-accounts/${account.id}/movements`, 'super')).body.data.movements.find((m) => m.id === inv.id);
    assert.deepEqual([owner.source, owner.counterparty, owner.reference, owner.amount], ['coffee', 'Inversión NexCoffe', 'Abono de mitad de año', '-350000.00']);
    const fin = (await api('get', `/financial-accounts/${account.id}/movements`, 'fin')).body.data.movements.find((m) => m.id === inv.id);
    assert.deepEqual([fin.counterparty, fin.reference], ['Inversión NexCoffe', null]);

    // Reporte de flujo por mes y por cuenta.
    const cashflow = (await api('get', `/reports/cashflow?${period}`, 'super')).body.data;
    assert.ok(cashflow.columns.some((c) => c.key === 'coffeeInvestments' && c.label === 'Inversión NexCoffe'));
    const byAccount = (await api('get', `/reports/cashflow?${period}&groupBy=account`, 'super')).body.data;
    const row = byAccount.rows.find((r) => r.id === account.id);
    if (row) assert.deepEqual([row.outflows, row.closing], ['350000.00', '1650000.00']);

    // La cuenta ya tiene movimientos: no se cambia su saldo inicial.
    const edit = await api('patch', `/financial-accounts/${account.id}`, 'super').send({ openingBalance: '1' });
    assert.equal(edit.status, 409);
  });

  it('valida el origen del dinero', async () => {
    const account = await newAccount();
    const cases = [
      [{ fundingSource: 'account' }, /Elige la cuenta/],
      [{ fundingSource: 'account', financialAccountId: account.id, investmentDate: addDays(today, -61) }, /antes de NexCore/],
      [{ fundingSource: 'own', financialAccountId: account.id }, /Solo se elige cuenta/],
      [{ fundingSource: 'loan' }, /préstamo/],
      [{ fundingSource: 'cash' }, /origen/],
      [{ investmentDate: addDays(today, 1) }, /futura/],
      [{ quantity: '2' }, /van juntas/],
      [{ amount: '0' }, /mayor que cero/],
      [{ activityType: 'harvest' }, /labor/],
      [{ lotId: randomUUID() }, /no existe/],
    ];
    for (const [body, message] of cases) {
      const res = await invest(body);
      assert.equal(res.status, 422, JSON.stringify(body));
      assert.match(JSON.stringify(res.body), message);
    }
    const retired = await newLot();
    await api('patch', `/coffee/lots/${retired.id}`, 'super').send({ status: 'retired' });
    assert.equal((await invest({ lotId: retired.id })).status, 422);
  });

  it('lo gastado antes de NexCore, préstamos y dinero propio no tocan las cuentas', async () => {
    const account = await newAccount();
    const historic = await invest({ fundingSource: 'historic', investmentDate: addMonths(today, -10), amount: '800000', activityType: 'planting', description: 'Siembra de los colinos' });
    assert.equal(historic.status, 201, JSON.stringify(historic.body));
    assert.equal(historic.body.data.lot, null, 'sin lote = toda la finca');
    const loan = await invest({ fundingSource: 'loan', fundingNote: 'Préstamo de mi primo', amount: '200000', activityType: 'weeding', description: 'Limpia con guadaña' });
    assert.equal(loan.status, 201);
    assert.equal(await balanceOf(account.id), '2000000.00');
  });

  it('corrige lo descriptivo; el dinero se anula con un compensatorio', async () => {
    const account = await newAccount();
    const lot = await newLot();
    const inv = (await invest({ fundingSource: 'account', financialAccountId: account.id, amount: '90000', investmentDate: addDays(today, -5), lotId: lot.id })).body.data;

    const edit = await api('patch', `/coffee/investments/${inv.id}`, 'super').send({ activityType: 'foliar', product: 'Agrimins', quantity: '2', unit: 'l' });
    assert.equal(edit.status, 200, JSON.stringify(edit.body));
    assert.deepEqual([edit.body.data.activityType, edit.body.data.product, edit.body.data.quantity, edit.body.data.amount], ['foliar', 'Agrimins', '2.000', '90000.00']);

    assert.equal((await api('post', `/coffee/investments/${inv.id}/void`, 'super').send({ reason: 'no' })).status, 422);
    const voided = await api('post', `/coffee/investments/${inv.id}/void`, 'super').send({ reason: 'Me equivoqué de cuenta' });
    assert.equal(voided.status, 200, JSON.stringify(voided.body));
    assert.equal(voided.body.data.status, 'void');
    assert.equal(voided.body.data.reversal.investmentDate, today);
    assert.equal((await api('post', `/coffee/investments/${inv.id}/void`, 'super').send({ reason: 'Otra vez' })).status, 409);
    assert.equal((await api('patch', `/coffee/investments/${inv.id}`, 'super').send({ notes: 'x' })).status, 409);

    assert.equal(await balanceOf(account.id), '2000000.00', 'hoy el saldo vuelve completo');
    assert.equal(await balanceOf(account.id, addDays(today, -1)), '1910000.00', 'el saldo pasado no cambia');
    const lotAfter = (await api('get', `/coffee/lots/${lot.id}`, 'super')).body.data;
    assert.equal(lotAfter.invested.direct, '0.00', 'lo anulado no cuenta');
  });

  it('lista con filtros y totales vigentes por labor y por origen', async () => {
    const lot = await newLot();
    await invest({ lotId: lot.id, activityType: 'fertilizer', amount: '300000' });
    await invest({ lotId: lot.id, activityType: 'weeding', amount: '120000', description: 'Limpia general' });
    await invest({ lotId: lot.id, activityType: 'weeding', amount: '80000', fundingSource: 'loan', fundingNote: 'Banco agrario', description: 'Limpia de calles' });
    const res = await api('get', `/coffee/investments?lotId=${lot.id}`, 'super');
    assert.equal(res.status, 200);
    assert.equal(res.body.data.length, 3);
    const { totals } = res.body.meta;
    assert.deepEqual([totals.count, totals.amountBase], [3, '500000.00']);
    assert.deepEqual(totals.byActivity.map((r) => [r.activityType, r.amountBase]), [['fertilizer', '300000.00'], ['weeding', '200000.00']]);
    assert.deepEqual(totals.byFunding.map((r) => [r.fundingSource, r.amountBase]), [['own', '420000.00'], ['loan', '80000.00']]);
    const filtered = await api('get', `/coffee/investments?lotId=${lot.id}&activityType=weeding&search=calles`, 'super');
    assert.deepEqual(filtered.body.data.map((r) => r.description), ['Limpia de calles']);
  });

  it('auditoría: el detalle solo con coffee.read', async () => {
    const inv = (await invest({ description: 'Fumigación contra broca', activityType: 'pest_control' })).body.data;
    const admin = await api('get', `/audit-logs/history/coffee_investment/${inv.id}`, 'admin');
    assert.equal(admin.status, 200);
    assert.equal(admin.body.data.rows[0].newValues.description, '•••');
    const owner = await api('get', `/audit-logs/history/coffee_investment/${inv.id}`, 'super');
    assert.equal(owner.body.data.rows[0].newValues.description, 'Fumigación contra broca');
  });
});

describe('Plan de labores, panel y calendario', () => {
  it('calcula la próxima labor con la última inversión y avisa las vencidas', async () => {
    const lot = await newLot();
    const plan = await api('post', '/coffee/care-plans', 'super').send({ lotId: lot.id, activityType: 'fertilizer', intervalValue: 4, intervalUnit: 'month' });
    assert.equal(plan.status, 201, JSON.stringify(plan.body));
    assert.deepEqual([plan.body.data.lastDone, plan.body.data.nextDue, plan.body.data.dueStatus], [null, today, 'soon'], 'sin historia: empieza hoy');

    const last = addMonths(today, -5);
    await invest({ lotId: lot.id, activityType: 'fertilizer', investmentDate: last });
    const overdue = (await api('get', `/coffee/care-plans?lotId=${lot.id}`, 'super')).body.data[0];
    assert.deepEqual([overdue.lastDone, overdue.nextDue, overdue.dueStatus], [last, addMonths(last, 4), 'overdue']);

    // Lo de toda la finca también cuenta para el plan del lote.
    await invest({ activityType: 'fertilizer', investmentDate: addDays(today, -2) });
    const ok = (await api('get', `/coffee/care-plans?lotId=${lot.id}`, 'super')).body.data[0];
    assert.deepEqual([ok.lastDone, ok.nextDue, ok.dueStatus], [addDays(today, -2), addMonths(addDays(today, -2), 4), 'ok']);

    const dup = await api('post', '/coffee/care-plans', 'super').send({ lotId: lot.id, activityType: 'fertilizer', intervalValue: 2, intervalUnit: 'month' });
    assert.equal(dup.status, 409);
    const tooLong = await api('post', '/coffee/care-plans', 'super').send({ lotId: lot.id, activityType: 'weeding', intervalValue: 30, intervalUnit: 'month' });
    assert.equal(tooLong.status, 422);

    const weekly = await api('post', '/coffee/care-plans', 'super').send({ activityType: 'transport', intervalValue: 6, intervalUnit: 'week', startOn: addDays(today, 3) });
    assert.equal(weekly.status, 201);
    const calendar = await api('get', `/calendar?from=${today}&to=${addDays(today, 10)}`, 'super');
    assert.equal(calendar.status, 200, JSON.stringify(calendar.body));
    assert.ok(calendar.body.data.items.some((i) => i.source === 'coffee' && i.id === weekly.body.data.id && i.title === 'Transporte · Toda la finca' && i.date === addDays(today, 3)));
    const finCalendar = await api('get', `/calendar?from=${today}&to=${addDays(today, 10)}`, 'fin');
    assert.ok(!finCalendar.body.data.available.includes('coffee'));

    assert.equal((await api('delete', `/coffee/care-plans/${weekly.body.data.id}`, 'super')).status, 200);
  });

  it('el panel suma lo vigente, reparte lo de toda la finca según árboles y da el costo por árbol', async () => {
    // Base limpia para comparar cifras exactas.
    await CoffeeCarePlan.destroy({ where: { companyId: nexoon.id } });
    await CoffeeInvestment.destroy({ where: { companyId: nexoon.id, kind: 'reversal' } });
    await CoffeeInvestment.destroy({ where: { companyId: nexoon.id } });
    await CoffeeLot.destroy({ where: { companyId: nexoon.id } });

    const a = await newLot({ trees: 3000, plantedOn: addMonths(today, -11) });
    const b = await newLot({ trees: 1000, plantedOn: addMonths(today, -20) });
    const account = await newAccount();
    await invest({ lotId: a.id, amount: '600000', fundingSource: 'account', financialAccountId: account.id });
    await invest({ lotId: b.id, amount: '200000', activityType: 'weeding', fundingSource: 'historic', investmentDate: addMonths(today, -6) });
    await invest({ amount: '400000', activityType: 'supplies', fundingSource: 'loan', fundingNote: 'Cooperativa' });
    const voided = (await invest({ lotId: a.id, amount: '999999' })).body.data;
    await api('post', `/coffee/investments/${voided.id}/void`, 'super').send({ reason: 'Prueba de anulación' });

    const res = await api('get', '/coffee/panel', 'super');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const p = res.body.data;
    assert.deepEqual([p.totals.invested, p.totals.count, p.totals.lots, p.totals.trees, p.totals.perTree, p.totals.fromNexoon, p.totals.farmWide], ['1200000.00', 3, 2, 4000, '300.00', '800000.00', '400000.00']);
    const lotA = p.lots.find((l) => l.id === a.id);
    const lotB = p.lots.find((l) => l.id === b.id);
    assert.deepEqual([lotA.invested.direct, lotA.invested.farmShare, lotA.invested.total, lotA.invested.perTree], ['600000.00', '300000.00', '900000.00', '300.00']);
    assert.deepEqual([lotB.invested.direct, lotB.invested.farmShare, lotB.invested.total], ['200000.00', '100000.00', '300000.00']);
    assert.equal(p.nextHarvest.id, b.id, 'el lote más viejo cosecha primero');
    assert.deepEqual(p.byActivity.map((r) => r.activityType), ['fertilizer', 'supplies', 'weeding']);
    const lastMonth = p.months[p.months.length - 1];
    assert.equal(lastMonth.month, today.slice(0, 7));
    assert.equal(lastMonth.cumulative, '1200000.00');
    assert.ok(p.months.length >= 7);

    const lookups = (await api('get', '/coffee/lookups', 'super')).body.data;
    assert.ok(lookups.lots.some((l) => l.id === a.id));
    assert.ok(lookups.accounts.some((acc) => acc.id === account.id));
  });
});
