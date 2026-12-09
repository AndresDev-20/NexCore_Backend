'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const {
  sequelize, Company, CompanySequence, CompanyCurrency, Category, Client, Vendor, Receivable, Payable, Payment, PaymentAllocation,
  FinancialAccount, AccountTransfer, AuditLog, Role, Permission, RolePermission, UserRole, Project,
} = require('../src/api/models');
const { todayIn, addDays } = require('../src/utils/dates');
const { subtractDecimal } = require('../src/utils/decimal');
const { createTestUser, removeTestUsers } = require('./helpers/users');
const { sellProject, removeSales } = require('./helpers/sales');

const trackedUsers = [];
const customRoleIds = [];
const tokens = {};
const otherCompanies = [];
let nexoon;
let today;
let income;
let expense;
let originalCurrencies = [];

async function customRole(slug, keys) {
  const role = await Role.create({ companyId: nexoon.id, slug: `${slug}_${randomUUID().slice(0, 6)}`, name: `${slug} ${randomUUID().slice(0, 4)}` });
  const permissions = await Permission.findAll({ where: { key: keys } });
  await RolePermission.bulkCreate(permissions.map((p) => ({ roleId: role.id, permissionId: p.id })));
  customRoleIds.push(role.id);
  return role.slug;
}

async function loginAs(roleSlug, key) {
  const entry = await createTestUser({ role: roleSlug });
  trackedUsers.push(entry);
  const res = await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password });
  tokens[key] = res.body.data.accessToken;
}

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  today = todayIn(nexoon.timezone);
  originalCurrencies = await CompanyCurrency.findAll({ where: { companyId: nexoon.id }, raw: true });
  await CompanyCurrency.upsert({ companyId: nexoon.id, currencyCode: 'USD', isActive: true });
  income = await Category.findOne({ where: { companyId: nexoon.id, type: 'income', isActive: true } });
  expense = await Category.findOne({ where: { companyId: nexoon.id, type: 'expense', isActive: true } });
  await loginAs('finance', 'finance');
  await loginAs('superadmin', 'owner');
  await loginAs('project_manager', 'pm');
  await loginAs(await customRole('auxiliar', ['finance.read', 'finance.create']), 'aux');
});

after(async () => {
  const companyIds = [nexoon.id, ...otherCompanies.map((c) => c.id)];
  await AccountTransfer.destroy({ where: { companyId: companyIds, kind: 'reversal' } });
  await AccountTransfer.destroy({ where: { companyId: companyIds } });
  await PaymentAllocation.destroy({ where: { companyId: companyIds } });
  await Payment.destroy({ where: { companyId: companyIds, kind: 'reversal' } });
  await Payment.destroy({ where: { companyId: companyIds } });
  await Receivable.destroy({ where: { companyId: companyIds } });
  await Payable.destroy({ where: { companyId: companyIds } });
  await removeSales({ companyId: companyIds });
  await Project.destroy({ where: { companyId: companyIds } });
  await FinancialAccount.destroy({ where: { companyId: companyIds } });
  await Client.destroy({ where: { companyId: companyIds } });
  await Vendor.destroy({ where: { companyId: companyIds } });
  await CompanySequence.destroy({ where: { companyId: companyIds } });
  await CompanyCurrency.destroy({ where: { companyId: nexoon.id } });
  await CompanyCurrency.bulkCreate(originalCurrencies);
  await AuditLog.destroy({ where: { companyId: nexoon.id } });
  await removeTestUsers(trackedUsers);
  await UserRole.destroy({ where: { roleId: customRoleIds } });
  await RolePermission.destroy({ where: { roleId: customRoleIds } });
  await Role.destroy({ where: { id: customRoleIds } });
  await Company.destroy({ where: { id: otherCompanies.map((c) => c.id) } });
  await sequelize.close();
});

const api = (method, path, who = 'finance') =>
  request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);

const newAccount = (extra = {}) =>
  FinancialAccount.create({ companyId: nexoon.id, name: `Cuenta ${randomUUID().slice(0, 6)}`, type: 'bank', currencyCode: 'COP', openingBalance: '0', openingDate: '2026-01-01', ...extra });
const newClient = () => Client.create({ companyId: nexoon.id, type: 'company', name: `Cliente ${randomUUID().slice(0, 6)}`, status: 'client' });
const newVendor = () => Vendor.create({ companyId: nexoon.id, name: `Proveedor ${randomUUID().slice(0, 6)}` });

async function ok(res, status = 200) {
  assert.equal(res.status, status, JSON.stringify(res.body));
  return res.body.data;
}

async function payment(body) {
  const draft = await ok(await api('post', '/payments').send(body), 201);
  return ok(await api('post', `/payments/${draft.id}/confirm`).send({}));
}

async function issued(path, body, issueBody = {}) {
  const draft = await ok(await api('post', path).send(body), 201);
  return ok(await api('post', `${path}/${draft.id}/issue`).send(issueBody));
}

const balanceOf = async (accountId, date) => {
  const data = await ok(await api('get', `/financial-accounts/balances${date ? `?date=${date}` : ''}`));
  return data.accounts.find((a) => a.id === accountId)?.balance;
};

describe('Traslados entre cuentas', () => {
  it('misma moneda: sale y entra lo mismo, con código TR y saldos actualizados', async () => {
    const bank = await newAccount({ openingBalance: '1000000' });
    const cash = await newAccount({ type: 'cash' });
    const transfer = await ok(await api('post', '/account-transfers').send({ fromAccountId: bank.id, toAccountId: cash.id, amountFrom: '250000', reference: 'Retiro cajero' }), 201);
    assert.match(transfer.code, /^TR-\d{4,}$/);
    assert.equal(transfer.amountTo, '250000.00');
    assert.equal(transfer.exchangeRate, '1.000000');
    assert.equal(transfer.transferDate, today);
    assert.equal(await balanceOf(bank.id), '750000.00');
    assert.equal(await balanceOf(cash.id), '250000.00');
    assert.ok(await AuditLog.findOne({ where: { entityId: transfer.id, action: 'account_transfer.created' } }));

    // La cuenta ya tiene movimientos: su saldo inicial no cambia.
    assert.equal((await api('patch', `/financial-accounts/${cash.id}`).send({ openingBalance: '1' })).status, 409);
  });

  it('valida cuentas, montos y fechas; registrar exige finance.approve', async () => {
    const a = await newAccount();
    const b = await newAccount();
    const base = { fromAccountId: a.id, toAccountId: b.id, amountFrom: '100' };
    const err = async (body, field) => {
      const res = await api('post', '/account-transfers').send({ ...base, ...body });
      assert.equal(res.status, 422, `${field}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.error.details[0].field, field);
    };
    await err({ toAccountId: a.id }, 'toAccountId');
    await err({ amountTo: '99' }, 'amountTo');
    await err({ amountFrom: '0' }, 'amountFrom');
    await err({ transferDate: addDays(today, 1) }, 'transferDate');
    await err({ transferDate: '2025-12-31' }, 'transferDate');
    await err({ toAccountId: (await newAccount({ isActive: false })).id }, 'toAccountId');
    await err({ fromAccountId: randomUUID() }, 'fromAccountId');
    assert.equal((await api('post', '/account-transfers', 'aux').send(base)).status, 403);
    assert.equal((await api('get', '/account-transfers', 'pm')).status, 403);
  });

  it('distinta moneda: guarda ambos montos y la tasa implícita', async () => {
    const usd = await newAccount({ currencyCode: 'USD', type: 'digital_wallet', openingBalance: '500' });
    const cop = await newAccount();
    const res = await api('post', '/account-transfers').send({ fromAccountId: usd.id, toAccountId: cop.id, amountFrom: '100' });
    assert.equal(res.status, 422);
    assert.equal(res.body.error.details[0].field, 'amountTo');
    const transfer = await ok(await api('post', '/account-transfers').send({ fromAccountId: usd.id, toAccountId: cop.id, amountFrom: '100', amountTo: '395000' }), 201);
    assert.equal(transfer.exchangeRate, '3950.000000');
    assert.equal(await balanceOf(usd.id), '400.00');
    assert.equal(await balanceOf(cop.id), '395000.00');
  });

  it('anular crea el movimiento compensatorio hoy: el saldo de fechas pasadas no cambia', async () => {
    const bank = await newAccount({ openingBalance: '1000' });
    const cash = await newAccount({ type: 'cash' });
    const yesterday = addDays(today, -1);
    const transfer = await ok(await api('post', '/account-transfers').send({ fromAccountId: bank.id, toAccountId: cash.id, amountFrom: '300', transferDate: yesterday }), 201);

    assert.equal((await api('post', `/account-transfers/${transfer.id}/void`).send({ reason: 'Cuenta equivocada' })).status, 403);
    const voided = await ok(await api('post', `/account-transfers/${transfer.id}/void`, 'owner').send({ reason: 'Cuenta equivocada' }));
    assert.equal(voided.status, 'void');
    assert.equal(voided.reversal.transferDate, today);
    assert.equal((await api('post', `/account-transfers/${transfer.id}/void`, 'owner').send({ reason: 'Otra vez' })).status, 409);

    assert.equal(await balanceOf(bank.id, yesterday), '700.00'); // el pasado se conserva
    assert.equal(await balanceOf(bank.id), '1000.00');
    assert.equal(await balanceOf(cash.id), '0.00');
    const list = await ok(await api('get', `/account-transfers?accountId=${bank.id}&includeReversals=true`));
    assert.equal(list.length, 2);
    const reversal = list.find((t) => t.kind === 'reversal');
    assert.equal((await api('post', `/account-transfers/${reversal.id}/void`, 'owner').send({ reason: 'Compensación' })).status, 409);
  });
});

describe('Saldos y libro de una cuenta', () => {
  it('saldo a una fecha y libro con saldo acumulado', async () => {
    const client = await newClient();
    const vendor = await newVendor();
    const bank = await newAccount({ openingBalance: '1000000', openingDate: '2026-04-01' });
    const other = await newAccount({ openingDate: '2026-01-01' });
    await payment({ direction: 'incoming', clientId: client.id, financialAccountId: bank.id, amount: '500000', paymentDate: '2026-04-10' });
    await ok(await api('post', '/account-transfers').send({ fromAccountId: bank.id, toAccountId: other.id, amountFrom: '200000', transferDate: '2026-04-15' }), 201);
    await payment({ direction: 'outgoing', vendorId: vendor.id, financialAccountId: bank.id, amount: '100000', paymentDate: '2026-05-02' });
    // Un borrador no mueve dinero.
    await ok(await api('post', '/payments').send({ direction: 'incoming', clientId: client.id, financialAccountId: bank.id, amount: '999', paymentDate: '2026-04-20' }), 201);

    assert.equal(await balanceOf(bank.id, '2026-03-31'), null); // antes del saldo inicial
    assert.equal(await balanceOf(bank.id, '2026-04-30'), '1300000.00');
    assert.equal(await balanceOf(bank.id, '2026-05-31'), '1200000.00');

    const ledger = await ok(await api('get', `/financial-accounts/${bank.id}/movements?dateFrom=2026-03-01&dateTo=2026-04-30`));
    assert.equal(ledger.dateFrom, '2026-04-01'); // empieza en el saldo inicial
    assert.equal(ledger.openingBalance, '1000000.00');
    assert.equal(ledger.inflows, '500000.00');
    assert.equal(ledger.outflows, '200000.00');
    assert.equal(ledger.closingBalance, '1300000.00');
    assert.deepEqual(ledger.movements.map((m) => [m.source, m.amount, m.balance]), [
      ['payment', '500000.00', '1500000.00'],
      ['transfer', '-200000.00', '1300000.00'],
    ]);
    assert.equal(ledger.movements[0].counterparty, client.name);
    assert.equal(ledger.movements[1].counterparty, other.name);

    const may = await ok(await api('get', `/financial-accounts/${bank.id}/movements?dateFrom=2026-05-01&dateTo=2026-05-31`));
    assert.equal(may.openingBalance, '1300000.00');
    assert.equal(may.closingBalance, '1200000.00');
    assert.equal((await api('get', `/financial-accounts/${bank.id}/movements?dateFrom=2026-05-31&dateTo=2026-05-01`)).status, 422);

    const totals = (await ok(await api('get', '/financial-accounts/balances?date=2026-05-31'))).totalsByCurrency;
    assert.ok(totals.some((t) => t.currencyCode === 'COP'));
  });
});

describe('Resumen financiero', () => {
  it('separa facturado, causado, utilidad, recibido, pagado y flujo de caja', async () => {
    const client = await newClient();
    const vendor = await newVendor();
    const bank = await newAccount({ openingDate: '2026-01-01' });

    // Facturado en febrero: 1.000.000 + IVA 190.000 en pesos y USD 100 a 4.000.
    const cop = await issued('/receivables', { clientId: client.id, categoryId: income.id, concept: 'Desarrollo', subtotal: '1000000', taxAmount: '190000', issueDate: '2026-02-05' });
    await issued('/receivables', { clientId: client.id, categoryId: income.id, concept: 'Soporte', subtotal: '100', currencyCode: 'USD', issueDate: '2026-02-06' }, { exchangeRate: '4000' });
    // Causado en febrero: 300.000 + IVA 57.000.
    const bill = await issued('/payables', { vendorId: vendor.id, categoryId: expense.id, concept: 'Licencias', subtotal: '300000', taxAmount: '57000', issueDate: '2026-02-07' });
    // Borradores y anuladas no cuentan.
    await ok(await api('post', '/receivables').send({ clientId: client.id, categoryId: income.id, concept: 'Borrador', subtotal: '999', issueDate: '2026-02-08' }), 201);
    const wrong = await issued('/receivables', { clientId: client.id, categoryId: income.id, concept: 'Mal hecha', subtotal: '777', issueDate: '2026-02-09' });
    await ok(await api('post', `/receivables/${wrong.id}/void`, 'owner').send({ reason: 'Se facturó mal' }));

    // Recibido 500.000 (+ 20.000 de retención) y pagado 100.000 en febrero.
    const received = await payment({
      direction: 'incoming', clientId: client.id, financialAccountId: bank.id, amount: '500000', paymentDate: '2026-02-10',
      allocations: [{ documentId: cop.id, amount: '500000' }, { documentId: cop.id, kind: 'withholding', withholdingType: 'income_tax', amount: '20000' }],
    });
    await payment({ direction: 'outgoing', vendorId: vendor.id, financialAccountId: bank.id, amount: '100000', paymentDate: '2026-02-12', allocations: [{ documentId: bill.id, amount: '100000' }] });
    // Un traslado no es flujo con terceros.
    const cash = await newAccount({ type: 'cash' });
    await ok(await api('post', '/account-transfers').send({ fromAccountId: bank.id, toAccountId: cash.id, amountFrom: '50000', transferDate: '2026-02-13' }), 201);

    const summary = await ok(await api('get', '/finance/summary?dateFrom=2026-01-01&dateTo=2026-03-31'));
    assert.equal(summary.baseCurrency, 'COP');
    assert.deepEqual(summary.invoiced, { documents: 2, subtotal: '1400000.00', tax: '190000.00', total: '1590000.00' });
    assert.deepEqual(summary.incurred, { documents: 1, subtotal: '300000.00', tax: '57000.00', total: '357000.00' });
    // Fase 32: utilidad = lo cobrado − lo pagado, sin IVA.
    // Cobrado: 500.000 × 1.000.000/1.190.000 = 420.168,07 + retención 20.000 × 1.000.000/1.190.000 = 16.806,72.
    assert.equal(summary.collected, '436974.79');
    // Pagado: 100.000 × 300.000/357.000.
    assert.equal(summary.spent, '84033.61');
    assert.equal(summary.profit, '352941.18');
    assert.equal(summary.received, '500000.00');
    assert.equal(summary.paid, '100000.00');
    assert.equal(summary.netCashFlow, '400000.00');
    assert.equal(summary.withholdings.byClients, '20000.00');
    assert.deepEqual(summary.months.map((m) => m.month), ['2026-01', '2026-02', '2026-03']);
    const feb = summary.months[1];
    assert.equal(feb.invoiced, '1400000.00');
    assert.equal(feb.netCashFlow, '400000.00');
    assert.equal(feb.profit, '352941.18');
    assert.equal(summary.months[0].invoiced, '0.00');

    // Anular hoy el recibo no cambia febrero: la compensación cuenta en la fecha de la anulación.
    const before = await ok(await api('get', `/finance/summary?dateFrom=${today}&dateTo=${today}`));
    await ok(await api('post', `/payments/${received.id}/void`, 'owner').send({ reason: 'Consignación devuelta' }));
    const again = await ok(await api('get', '/finance/summary?dateFrom=2026-01-01&dateTo=2026-03-31'));
    assert.equal(again.received, '500000.00');
    assert.equal(again.withholdings.byClients, '0.00'); // la retención se reversó con el pago
    assert.equal(again.profit, '352941.18', 'la utilidad de febrero no cambia');
    const now = await ok(await api('get', `/finance/summary?dateFrom=${today}&dateTo=${today}`));
    assert.equal(now.received, subtractDecimal(before.received, '500000'));
    assert.equal(now.collected, subtractDecimal(before.collected, '436974.79'), 'lo cobrado se resta en la fecha de la anulación');
  });

  it('pendiente por cobrar y pagar, vencido, validaciones y permisos', async () => {
    const before = await ok(await api('get', '/finance/summary'));
    const client = await newClient();
    await issued('/receivables', { clientId: client.id, categoryId: income.id, concept: 'Vencida', subtotal: '1000', issueDate: '2026-03-01', dueDate: '2026-03-15' });
    const after = await ok(await api('get', '/finance/summary'));
    assert.equal(after.receivables.documents, before.receivables.documents + 1);
    assert.equal(after.receivables.overdueDocuments, before.receivables.overdueDocuments + 1);
    assert.equal(subtractDecimal(after.receivables.overdue, before.receivables.overdue), '1000.00');
    assert.equal(after.dateFrom, `${today.slice(0, 7)}-01`);

    assert.equal((await api('get', '/finance/summary?dateFrom=2026-03-01&dateTo=2026-02-01')).status, 422);
    assert.equal((await api('get', '/finance/summary?dateFrom=2023-01-01&dateTo=2026-02-01')).status, 422);
    assert.equal((await api('get', '/finance/summary', 'pm')).status, 403);
    assert.equal((await api('get', '/financial-accounts/balances', 'pm')).status, 403);
  });

  it('no mezcla datos de otra empresa', async () => {
    const company = await Company.create({ name: 'Ajena', slug: `ajena-${randomUUID().slice(0, 8)}` });
    otherCompanies.push(company);
    const foreign = await FinancialAccount.create({ companyId: company.id, name: 'Ajena', type: 'bank', currencyCode: 'COP', openingDate: '2026-01-01', openingBalance: '5' });
    assert.equal((await api('get', `/financial-accounts/${foreign.id}/movements`)).status, 404);
    const balances = await ok(await api('get', '/financial-accounts/balances'));
    assert.ok(!balances.accounts.some((a) => a.id === foreign.id));
    const mine = await newAccount();
    const res = await api('post', '/account-transfers').send({ fromAccountId: mine.id, toAccountId: foreign.id, amountFrom: '1' });
    assert.equal(res.status, 422);
  });
});

describe('Resumen de un cliente y de un proyecto (14.6)', () => {
  it('cliente: facturado, cobrado, pendiente, vencido, por moneda y saldo a favor', async () => {
    const client = await newClient();
    const bank = await newAccount({ openingDate: '2026-01-01' });
    const usd = await newAccount({ currencyCode: 'USD', type: 'digital_wallet', openingDate: '2026-01-01' });
    const late = await issued('/receivables', { clientId: client.id, categoryId: income.id, concept: 'Vencida', subtotal: '1000000', taxAmount: '190000', issueDate: '2026-03-01', dueDate: '2026-03-31' });
    await issued('/receivables', { clientId: client.id, categoryId: income.id, concept: 'En USD', subtotal: '100', currencyCode: 'USD' }, { exchangeRate: '4000' });
    await ok(await api('post', '/receivables').send({ clientId: client.id, categoryId: income.id, concept: 'Borrador', subtotal: '5' }), 201); // no cuenta
    // Abono de 190.000 y 50.000 que quedan a favor.
    await payment({ direction: 'incoming', clientId: client.id, financialAccountId: bank.id, amount: '240000', paymentDate: '2026-04-01', allocations: [{ documentId: late.id, amount: '190000' }] });
    await ok(await api('post', '/payments').send({ direction: 'incoming', clientId: client.id, financialAccountId: usd.id, amount: '10', paymentDate: today, confirm: true, exchangeRate: '4000' }), 201);

    const data = await ok(await api('get', `/finance/clients/${client.id}/summary`));
    assert.equal(data.baseCurrency, 'COP');
    assert.equal(data.receivables.documents, 2);
    assert.equal(data.receivables.openDocuments, 2);
    assert.equal(data.receivables.overdueDocuments, 1);
    assert.equal(data.receivables.subtotal, '1400000.00'); // 1.000.000 + 100 × 4.000
    assert.equal(data.receivables.total, '1590000.00');
    assert.equal(data.receivables.paid, '190000.00');
    assert.equal(data.receivables.balance, '1400000.00');
    assert.equal(data.receivables.overdue, '1000000.00');
    assert.deepEqual(data.receivables.byCurrency.map((c) => [c.currencyCode, c.balance]), [['COP', '1000000.00'], ['USD', '100.00']]);
    assert.deepEqual(data.credit.map((c) => [c.currencyCode, c.amount]).sort(), [['COP', '50000.00'], ['USD', '10.00']]);

    assert.equal((await api('get', `/finance/clients/${randomUUID()}/summary`)).status, 404);
    assert.equal((await api('get', `/finance/clients/${client.id}/summary`, 'pm')).status, 403);
  });

  it('proyecto: utilidad = cobrado − costos pagados, sin IVA; lo facturado y causado como referencia', async () => {
    const client = await newClient();
    const vendor = await newVendor();
    const bank = await newAccount({ openingDate: '2026-01-01' });
    const project = await Project.create({ companyId: nexoon.id, code: `T-${randomUUID().slice(0, 6)}`, name: 'Portal', category: 'other', currencyCode: 'COP' });
    await sellProject(project, client.id);
    const first = await issued('/receivables', { clientId: client.id, projectId: project.id, categoryId: income.id, concept: 'Entrega 1', subtotal: '1000000', taxAmount: '190000' });
    await issued('/receivables', { clientId: client.id, projectId: project.id, categoryId: income.id, concept: 'Entrega USD', subtotal: '100', currencyCode: 'USD' }, { exchangeRate: '4000' });
    const design = await issued('/payables', { vendorId: vendor.id, projectId: project.id, categoryId: expense.id, concept: 'Diseño', subtotal: '300000', taxAmount: '57000' });
    const voided = await issued('/payables', { vendorId: vendor.id, projectId: project.id, categoryId: expense.id, concept: 'Mal hecha', subtotal: '999999' });
    await ok(await api('post', `/payables/${voided.id}/void`, 'owner').send({ reason: 'Se registró mal' }));

    const data = await ok(await api('get', `/finance/projects/${project.id}/summary`));
    assert.equal(data.invoiced.subtotal, '1400000.00');
    assert.equal(data.invoiced.documents, 2);
    assert.equal(data.costs.subtotal, '300000.00');
    assert.equal(data.costs.total, '357000.00');
    assert.equal(data.costs.documents, 1); // la anulada no cuenta
    // Nada cobrado ni pagado todavía: utilidad 0.
    assert.equal(data.collected, '0.00');
    assert.equal(data.margin, '0.00');
    assert.equal(data.marginRatio, null);

    // El cliente paga toda la Entrega 1 y Nexoon paga el diseño.
    await payment({ direction: 'incoming', clientId: client.id, financialAccountId: bank.id, amount: '1190000', paymentDate: today, allocations: [{ documentId: first.id, amount: '1190000' }] });
    await payment({ direction: 'outgoing', vendorId: vendor.id, financialAccountId: bank.id, amount: '357000', paymentDate: today, allocations: [{ documentId: design.id, amount: '357000' }] });
    const paid = await ok(await api('get', `/finance/projects/${project.id}/summary`));
    assert.equal(paid.collected, '1000000.00');
    assert.deepEqual(paid.paidCosts, { direct: '300000.00', servers: '0.00' });
    assert.equal(paid.totalCosts, '300000.00');
    assert.equal(paid.margin, '700000.00');
    assert.equal(paid.marginRatio, '0.7000');

    const empty = await Project.create({ companyId: nexoon.id, code: `T-${randomUUID().slice(0, 6)}`, name: 'Vacío', category: 'other', currencyCode: 'COP' });
    const none = await ok(await api('get', `/finance/projects/${empty.id}/summary`));
    assert.equal(none.marginRatio, null);
    assert.equal(none.margin, '0.00');
  });
});

