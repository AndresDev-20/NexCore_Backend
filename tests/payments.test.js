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
  FinancialAccount, PaymentMethod, ExchangeRate, AuditLog, Role, Permission, RolePermission, UserRole,
} = require('../src/api/models');
const { todayIn, addDays } = require('../src/utils/dates');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const trackedUsers = [];
const customRoleIds = [];
const tokens = {};
const otherCompanies = [];
let nexoon;
let today;
let income;
let expense;
let method;
let cop; // cuenta en pesos
let usdAccount; // cuenta en dólares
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
  method = await PaymentMethod.findOne({ where: { companyId: nexoon.id, isActive: true } });
  cop = await FinancialAccount.create({ companyId: nexoon.id, name: `Bancolombia ${randomUUID().slice(0, 4)}`, type: 'bank', currencyCode: 'COP', openingBalance: '0', openingDate: '2026-01-01' });
  usdAccount = await FinancialAccount.create({ companyId: nexoon.id, name: `Payoneer ${randomUUID().slice(0, 4)}`, type: 'digital_wallet', currencyCode: 'USD', openingBalance: '0', openingDate: '2026-01-01' });
  await loginAs('finance', 'finance'); // leer, crear, editar, confirmar (no anular)
  await loginAs('superadmin', 'owner');
  await loginAs('project_manager', 'pm');
  await loginAs(await customRole('auxiliar', ['finance.read', 'finance.create']), 'aux');
});

after(async () => {
  const companyIds = [nexoon.id, ...otherCompanies.map((c) => c.id)];
  await PaymentAllocation.destroy({ where: { companyId: companyIds } });
  // Primero las compensaciones (apuntan al pago original).
  await Payment.destroy({ where: { companyId: companyIds, kind: 'reversal' } });
  await Payment.destroy({ where: { companyId: companyIds } });
  await Receivable.destroy({ where: { companyId: companyIds } });
  await Payable.destroy({ where: { companyId: companyIds } });
  await FinancialAccount.destroy({ where: { companyId: companyIds } });
  await Client.destroy({ where: { companyId: companyIds } });
  await Vendor.destroy({ where: { companyId: companyIds } });
  await CompanySequence.destroy({ where: { companyId: companyIds } });
  await ExchangeRate.destroy({ where: { companyId: nexoon.id } });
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

const api = (method_, path, who = 'finance') =>
  request(app)[method_](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);

const newClient = () => Client.create({ companyId: nexoon.id, type: 'company', name: `Cliente ${randomUUID().slice(0, 6)}`, status: 'client' });
const newVendor = () => Vendor.create({ companyId: nexoon.id, name: `Proveedor ${randomUUID().slice(0, 6)}` });

/** Cuenta por cobrar emitida. */
async function receivable(clientId, extra = {}, issueBody = {}) {
  const res = await api('post', '/receivables').send({ clientId, categoryId: income.id, concept: 'Desarrollo', subtotal: '1000000', taxAmount: '190000', ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const issued = await api('post', `/receivables/${res.body.data.id}/issue`).send(issueBody);
  assert.equal(issued.status, 200, JSON.stringify(issued.body));
  return issued.body.data;
}

async function draftPayment(body, who = 'finance') {
  const res = await api('post', '/payments', who).send({ direction: 'incoming', financialAccountId: cop.id, paymentMethodId: method.id, ...body });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}

async function confirmed(body) {
  const draft = await draftPayment(body);
  const res = await api('post', `/payments/${draft.id}/confirm`).send({});
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.data;
}

const getReceivable = async (id) => (await api('get', `/receivables/${id}`)).body.data;

describe('Pagos: recibos y aplicación', () => {
  it('el borrador no mueve nada; confirmar aplica, asigna código RC y deja el documento parcial y luego pagado', async () => {
    const client = await newClient();
    const doc = await receivable(client.id);
    const draft = await draftPayment({ clientId: client.id, amount: '500000', reference: 'TRX-1', allocations: [{ documentId: doc.id, amount: '500000' }] });
    assert.equal(draft.status, 'draft');
    assert.equal(draft.code, null);
    assert.equal(draft.currencyCode, 'COP');
    assert.equal(draft.allocations.length, 1);
    assert.equal((await getReceivable(doc.id)).amountPaid, '0.00');

    const first = await api('post', `/payments/${draft.id}/confirm`).send({});
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.match(first.body.data.code, /^RC-\d{4,}$/);
    assert.equal(first.body.data.exchangeRate, '1.000000');
    assert.equal(first.body.data.amountBase, '500000.00');
    assert.equal(first.body.data.amountAllocated, '500000.00');
    assert.equal(first.body.data.unapplied, '0.00');
    let after = await getReceivable(doc.id);
    assert.equal(after.status, 'partially_paid');
    assert.equal(after.balance, '690000.00');

    await confirmed({ clientId: client.id, amount: '690000', allocations: [{ documentId: doc.id, amount: '690000' }] });
    after = await getReceivable(doc.id);
    assert.equal(after.status, 'paid');
    assert.equal(after.balance, '0.00');
    assert.ok(await AuditLog.findOne({ where: { entityId: draft.id, action: 'payment.confirmed' } }));

    // Pagado y con pagos: no se anula ni acepta más.
    assert.equal((await api('post', `/receivables/${doc.id}/void`, 'owner').send({ reason: 'Ya no aplica' })).status, 409);
    const extra = await api('post', '/payments').send({ direction: 'incoming', clientId: client.id, financialAccountId: cop.id, amount: '1', allocations: [{ documentId: doc.id, amount: '1' }] });
    assert.equal(extra.status, 422);
  });

  it('valida saldo del documento, monto del pago, tercero, estado, fecha y cuenta', async () => {
    const client = await newClient();
    const doc = await receivable(client.id);
    const base = { direction: 'incoming', clientId: client.id, financialAccountId: cop.id, amount: '100' };
    const err = async (body, field) => {
      const res = await api('post', '/payments').send({ ...base, ...body });
      assert.equal(res.status, 422, `${field}: ${JSON.stringify(res.body)}`);
      assert.ok(res.body.error.details.some((d) => d.field === field), `${field}: ${JSON.stringify(res.body.error.details)}`);
    };
    await err({ amount: '2000000', allocations: [{ documentId: doc.id, amount: '1190000.01' }] }, 'allocations[0].amount');
    await err({ allocations: [{ documentId: doc.id, amount: '101' }] }, 'allocations');
    await err({ allocations: [{ documentId: (await receivable((await newClient()).id)).id, amount: '10' }] }, 'allocations[0].documentId');
    const draftDoc = await api('post', '/receivables').send({ clientId: client.id, categoryId: income.id, concept: 'Sin emitir', subtotal: '10' });
    await err({ allocations: [{ documentId: draftDoc.body.data.id, amount: '10' }] }, 'allocations[0].documentId');
    await err({ allocations: [{ documentId: doc.id, amount: '10' }, { documentId: doc.id, amount: '5' }] }, 'allocations[1].documentId');
    await err({ paymentDate: addDays(today, 1) }, 'paymentDate');
    await err({ paymentDate: '2025-12-31' }, 'paymentDate');
    await err({ amount: '0' }, 'amount');
    await err({ vendorId: (await newVendor()).id }, 'vendorId');
    const inactive = await FinancialAccount.create({ companyId: nexoon.id, name: `Cerrada ${randomUUID().slice(0, 4)}`, type: 'cash', currencyCode: 'COP', openingDate: '2026-01-01', isActive: false });
    await err({ financialAccountId: inactive.id }, 'financialAccountId');

    // Un egreso solo aplica a cuentas por pagar del mismo proveedor.
    const res = await api('post', '/payments').send({ direction: 'outgoing', vendorId: (await newVendor()).id, financialAccountId: cop.id, amount: '10', allocations: [{ documentId: doc.id, amount: '10' }] });
    assert.equal(res.status, 422);
  });

  it('retención: salda el documento sin dinero y la caja solo cuenta lo recibido', async () => {
    const client = await newClient();
    const doc = await receivable(client.id); // 1.190.000
    const payment = await confirmed({
      clientId: client.id,
      amount: '1165000',
      allocations: [
        { documentId: doc.id, amount: '1165000' },
        { documentId: doc.id, kind: 'withholding', withholdingType: 'income_tax', amount: '25000' },
      ],
    });
    assert.equal(payment.amountAllocated, '1165000.00');
    const w = payment.allocations.find((a) => a.kind === 'withholding');
    assert.equal(w.amountPayment, '0.00');
    assert.equal(w.withholdingType, 'income_tax');
    assert.equal((await getReceivable(doc.id)).status, 'paid');

    const missingType = await api('post', '/payments').send({ direction: 'incoming', clientId: client.id, financialAccountId: cop.id, amount: '10', allocations: [{ documentId: doc.id, kind: 'withholding', amount: '1' }] });
    assert.equal(missingType.status, 422);
  });

  it('otra moneda: exige y guarda la tasa usada; tasa a la moneda base del día del pago', async () => {
    const client = await newClient();
    const usdDoc = await receivable(client.id, { currencyCode: 'USD', subtotal: '100.00', taxAmount: '0' }, { exchangeRate: '4000' });

    const noRate = await api('post', '/payments').send({ direction: 'incoming', clientId: client.id, financialAccountId: cop.id, amount: '395000', allocations: [{ documentId: usdDoc.id, amount: '100' }] });
    assert.equal(noRate.status, 422);
    assert.equal(noRate.body.error.details[0].field, 'allocations[0].exchangeRate');

    // Pago en pesos de una cuenta en dólares.
    const inCop = await confirmed({ clientId: client.id, amount: '197500', allocations: [{ documentId: usdDoc.id, amount: '50', exchangeRate: '3950' }] });
    assert.equal(inCop.allocations[0].amountPayment, '197500.00');
    assert.equal(inCop.allocations[0].exchangeRate, '3950.000000');

    // Pago en dólares a la cuenta en dólares: necesita la tasa a la moneda base.
    const draft = await draftPayment({ clientId: client.id, financialAccountId: usdAccount.id, paymentMethodId: null, amount: '50', allocations: [{ documentId: usdDoc.id, amount: '50' }] });
    assert.equal(draft.currencyCode, 'USD');
    const missing = await api('post', `/payments/${draft.id}/confirm`).send({});
    assert.equal(missing.status, 422);
    assert.equal(missing.body.error.details[0].field, 'exchangeRate');
    const ok = await api('post', `/payments/${draft.id}/confirm`).send({ exchangeRate: '3990.5' });
    assert.equal(ok.body.data.amountBase, '199525.00');
    assert.equal((await getReceivable(usdDoc.id)).status, 'paid');
  });

  it('saldo a favor: lo no aplicado se aplica después, sin superar lo disponible', async () => {
    const client = await newClient();
    const a = await receivable(client.id, { subtotal: '300', taxAmount: '0' });
    const advance = await confirmed({ clientId: client.id, amount: '500', allocations: [{ documentId: a.id, amount: '300' }] });
    assert.equal(advance.unapplied, '200.00');
    assert.equal((await api('get', `/payments?clientId=${client.id}&withUnapplied=true`)).body.meta.total, 1);

    const b = await receivable(client.id, { subtotal: '1000', taxAmount: '0' });
    assert.equal((await api('post', `/payments/${advance.id}/allocations`).send({ allocations: [{ documentId: b.id, amount: '201' }] })).status, 422);
    assert.equal((await api('post', `/payments/${advance.id}/allocations`, 'aux').send({ allocations: [{ documentId: b.id, amount: '200' }] })).status, 403);
    const res = await api('post', `/payments/${advance.id}/allocations`).send({ allocations: [{ documentId: b.id, amount: '200' }] });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.unapplied, '0.00');
    assert.equal(res.body.data.allocations.length, 2);
    assert.equal((await getReceivable(b.id)).balance, '800.00');
    assert.equal((await api('get', `/payments?clientId=${client.id}&withUnapplied=true`)).body.meta.total, 0);
  });
});

describe('Pagos: borradores, anulación y gasto ya pagado', () => {
  it('el borrador se edita (reemplaza aplicaciones) y se elimina; confirmado ya no', async () => {
    const client = await newClient();
    const a = await receivable(client.id);
    const b = await receivable(client.id);
    const draft = await draftPayment({ clientId: client.id, amount: '1000', allocations: [{ documentId: a.id, amount: '1000' }] });
    const edited = await api('patch', `/payments/${draft.id}`).send({ amount: '1500', allocations: [{ documentId: b.id, amount: '1500' }] });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.equal(edited.body.data.amount, '1500.00');
    assert.deepEqual(edited.body.data.allocations.map((x) => x.document.id), [b.id]);
    assert.equal((await api('patch', `/payments/${draft.id}`).send({ amount: '10' })).status, 422); // ya no alcanza para lo aplicado
    assert.equal((await api('patch', `/payments/${draft.id}`).send({ direction: 'outgoing' })).status, 422);

    assert.equal((await api('delete', `/payments/${draft.id}`)).status, 204);
    assert.equal(await PaymentAllocation.count({ where: { paymentId: draft.id } }), 0);

    const done = await confirmed({ clientId: client.id, amount: '10', allocations: [{ documentId: a.id, amount: '10' }] });
    assert.equal((await api('patch', `/payments/${done.id}`).send({ reference: 'X' })).status, 409);
    assert.equal((await api('delete', `/payments/${done.id}`)).status, 409);
    assert.equal((await api('post', `/payments/${done.id}/confirm`).send({})).status, 409);
  });

  it('anular reversa las aplicaciones y crea un movimiento compensatorio con la fecha de hoy', async () => {
    const client = await newClient();
    const doc = await receivable(client.id);
    const account = await FinancialAccount.create({ companyId: nexoon.id, name: `Caja ${randomUUID().slice(0, 4)}`, type: 'cash', currencyCode: 'COP', openingDate: '2026-01-01' });
    const payment = await confirmed({ clientId: client.id, financialAccountId: account.id, paymentDate: '2026-06-10', amount: '1190000', allocations: [{ documentId: doc.id, amount: '1190000' }] });
    assert.equal((await getReceivable(doc.id)).status, 'paid');

    // La cuenta ya tiene movimientos: su saldo inicial no cambia.
    assert.equal((await api('patch', `/financial-accounts/${account.id}`).send({ openingBalance: '5' })).status, 409);

    assert.equal((await api('post', `/payments/${payment.id}/void`).send({ reason: 'Consignación rechazada' })).status, 403);
    assert.equal((await api('post', `/payments/${payment.id}/void`, 'owner').send({ reason: 'no' })).status, 422);
    const res = await api('post', `/payments/${payment.id}/void`, 'owner').send({ reason: 'Consignación rechazada' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.status, 'void');
    assert.equal(res.body.data.unapplied, '0.00');
    assert.ok(res.body.data.allocations.every((a) => a.status === 'void'));
    assert.equal(res.body.data.reversal.paymentDate, today);

    const reversal = await Payment.findOne({ where: { reversesPaymentId: payment.id } });
    assert.equal(reversal.kind, 'reversal');
    assert.equal(reversal.direction, 'outgoing');
    assert.equal(reversal.amount, '1190000.00');
    assert.equal(reversal.paymentDate, today);
    assert.equal(reversal.status, 'confirmed');

    const after = await getReceivable(doc.id);
    assert.equal(after.status, 'issued');
    assert.equal(after.balance, '1190000.00');

    // Lo que queda: el pago original (anulado) y la compensación; nada se borró.
    assert.equal((await api('get', `/payments?financialAccountId=${account.id}`)).body.meta.total, 1);
    assert.equal((await api('get', `/payments?financialAccountId=${account.id}&includeReversals=true`)).body.meta.total, 2);
    assert.equal((await api('post', `/payments/${payment.id}/void`, 'owner').send({ reason: 'Otra vez' })).status, 409);
    assert.equal((await api('post', `/payments/${reversal.id}/void`, 'owner').send({ reason: 'Compensación' })).status, 409);
    assert.ok(await AuditLog.findOne({ where: { entityId: payment.id, action: 'payment.voided' } }));

    // Ya sin pagos aplicados, el documento sí se puede anular.
    assert.equal((await api('post', `/receivables/${doc.id}/void`, 'owner').send({ reason: 'Se facturó mal' })).status, 200);
  });

  it('gasto ya pagado: cuenta por pagar emitida y egreso confirmado en un paso', async () => {
    const vendor = await newVendor();
    const res = await api('post', '/payables/paid').send({
      vendorId: vendor.id, categoryId: expense.id, concept: 'VPS noviembre', subtotal: '100000', taxAmount: '19000', externalInvoiceNumber: 'H-77',
      payment: { financialAccountId: cop.id, paymentMethodId: method.id },
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const { payable, payment } = res.body.data;
    assert.match(payable.code, /^CXP-/);
    assert.equal(payable.status, 'paid');
    assert.equal(payable.balance, '0.00');
    assert.match(payment.code, /^CE-\d{4,}$/);
    assert.equal(payment.direction, 'outgoing');
    assert.equal(payment.amount, '119000.00');
    assert.equal(payment.reference, 'H-77');
    assert.equal(payment.paymentDate, payable.issueDate);

    // En dólares pagado con la cuenta en pesos: exige la tasa usada; si falta, no queda nada a medias.
    const before = await Payable.count({ where: { companyId: nexoon.id } });
    const usd = { vendorId: vendor.id, categoryId: expense.id, concept: 'Dominio', subtotal: '12', currencyCode: 'USD', exchangeRate: '4000', payment: { financialAccountId: cop.id } };
    const missing = await api('post', '/payables/paid').send(usd);
    assert.equal(missing.status, 422);
    assert.equal(missing.body.error.details[0].field, 'payment.allocationRate');
    assert.equal(await Payable.count({ where: { companyId: nexoon.id } }), before);
    const ok = await api('post', '/payables/paid').send({ ...usd, payment: { financialAccountId: cop.id, allocationRate: '4100' } });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.data.payment.amount, '49200.00');
    assert.equal(ok.body.data.payable.totalBase, '48000.00');

    assert.equal((await api('post', '/payables/paid', 'aux').send(usd)).status, 403);

    // La misma factura del proveedor (H-77, ya registrada arriba): 409 en su campo y nada a medias.
    const payablesBefore = await Payable.count({ where: { companyId: nexoon.id } });
    const paymentsBefore = await Payment.count({ where: { companyId: nexoon.id } });
    const dup = await api('post', '/payables/paid').send({
      vendorId: vendor.id, categoryId: expense.id, concept: 'Repetida', subtotal: '1000', externalInvoiceNumber: 'H-77',
      payment: { financialAccountId: cop.id },
    });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error.details[0].field, 'externalInvoiceNumber');
    assert.equal(await Payable.count({ where: { companyId: nexoon.id } }), payablesBefore);
    assert.equal(await Payment.count({ where: { companyId: nexoon.id } }), paymentsBefore);
  });

  it('permisos y aislamiento entre empresas', async () => {
    const client = await newClient();
    const doc = await receivable(client.id);
    assert.equal((await api('get', '/payments', 'pm')).status, 403);
    const draft = await draftPayment({ clientId: client.id, amount: '10', allocations: [{ documentId: doc.id, amount: '10' }] }, 'aux');
    assert.equal((await api('post', `/payments/${draft.id}/confirm`, 'aux').send({})).status, 403);
    assert.equal((await api('patch', `/payments/${draft.id}`, 'aux').send({ amount: '20' })).status, 403);

    const company = await Company.create({ name: 'Ajena', slug: `ajena-${randomUUID().slice(0, 8)}` });
    otherCompanies.push(company);
    const foreignAccount = await FinancialAccount.create({ companyId: company.id, name: 'Banco ajeno', type: 'bank', currencyCode: 'COP', openingDate: '2026-01-01' });
    const foreignClient = await Client.create({ companyId: company.id, type: 'company', name: 'Ajeno', status: 'client' });
    const foreign = await Payment.create({
      companyId: company.id, direction: 'incoming', clientId: foreignClient.id, financialAccountId: foreignAccount.id, currencyCode: 'COP', paymentDate: today, amount: '5',
    });
    assert.equal((await api('get', `/payments/${foreign.id}`)).status, 404);
    assert.equal((await api('post', `/payments/${foreign.id}/confirm`).send({})).status, 404);
    const cross = await api('post', '/payments').send({ direction: 'incoming', clientId: client.id, financialAccountId: foreignAccount.id, amount: '5' });
    assert.equal(cross.status, 422);
    assert.equal(cross.body.error.details[0].field, 'financialAccountId');
  });

  it('la base impide aplicar más que el pago o sin documento', async () => {
    const client = await newClient();
    const values = { companyId: nexoon.id, direction: 'incoming', clientId: client.id, financialAccountId: cop.id, currencyCode: 'COP', paymentDate: today, amount: '10' };
    await assert.rejects(Payment.create({ ...values, amountAllocated: '11' }));
    await assert.rejects(Payment.create({ ...values, vendorId: (await newVendor()).id }));
    const p = await Payment.create(values);
    await assert.rejects(PaymentAllocation.create({ companyId: nexoon.id, paymentId: p.id, kind: 'cash', amount: '1', amountPayment: '1' }));
  });
});

describe('Pagos: guardar y confirmar en un paso (14.5)', () => {
  it('confirma al crear; sin finance.approve o sin tasa no queda nada a medias', async () => {
    const client = await newClient();
    const doc = await receivable(client.id);
    const body = { direction: 'incoming', clientId: client.id, financialAccountId: cop.id, amount: '100000', allocations: [{ documentId: doc.id, amount: '100000' }] };
    const before = await Payment.count({ where: { clientId: client.id } });

    assert.equal((await api('post', '/payments', 'aux').send({ ...body, confirm: true })).status, 403);
    const noRate = await api('post', '/payments').send({ direction: 'incoming', clientId: client.id, financialAccountId: usdAccount.id, amount: '10', confirm: true });
    assert.equal(noRate.status, 422);
    assert.equal(noRate.body.error.details[0].field, 'exchangeRate');
    assert.equal(await Payment.count({ where: { clientId: client.id } }), before);

    const res = await api('post', '/payments').send({ ...body, confirm: true });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.data.status, 'confirmed');
    assert.match(res.body.data.code, /^RC-/);
    assert.equal((await getReceivable(doc.id)).status, 'partially_paid');

    const usd = await api('post', '/payments').send({ direction: 'incoming', clientId: client.id, financialAccountId: usdAccount.id, amount: '10', confirm: true, exchangeRate: '4000' });
    assert.equal(usd.status, 201, JSON.stringify(usd.body));
    assert.equal(usd.body.data.amountBase, '40000.00');
    assert.equal(usd.body.data.unapplied, '10.00');

    // Sin confirm sigue siendo borrador y la tasa se ignora.
    const draft = await api('post', '/payments').send({ ...body, amount: '1', allocations: [], exchangeRate: '9' });
    assert.equal(draft.body.data.status, 'draft');
  });
});

