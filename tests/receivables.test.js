'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const {
  sequelize, Company, CompanySetting, CompanySequence, CompanyCurrency, Category, Client, Project, Receivable,
  ExchangeRate, AuditLog, Role, Permission, RolePermission, UserRole, FinancialAccount, Payment, PaymentAllocation,
} = require('../src/api/models');
const { todayIn, addDays } = require('../src/utils/dates');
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
let originalTerms;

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
  originalTerms = (await CompanySetting.findOne({ where: { companyId: nexoon.id } })).defaultPaymentTermsDays;
  await CompanySetting.update({ defaultPaymentTermsDays: 30 }, { where: { companyId: nexoon.id } });
  income = await Category.findOne({ where: { companyId: nexoon.id, type: 'income', isActive: true } });
  expense = await Category.findOne({ where: { companyId: nexoon.id, type: 'expense', isActive: true } });
  await CompanyCurrency.upsert({ companyId: nexoon.id, currencyCode: 'USD', isActive: true });
  await loginAs('finance', 'finance'); // leer, crear, editar, emitir (no anular)
  await loginAs('superadmin', 'owner'); // todo, incluido anular
  await loginAs('project_manager', 'pm'); // sin finanzas
  await loginAs(await customRole('auxiliar', ['finance.read', 'finance.create']), 'aux');
});

after(async () => {
  const companyIds = [nexoon.id, ...otherCompanies.map((c) => c.id)];
  await PaymentAllocation.destroy({ where: { companyId: companyIds } });
  await Payment.destroy({ where: { companyId: companyIds, kind: 'reversal' } });
  await Payment.destroy({ where: { companyId: companyIds } });
  await FinancialAccount.destroy({ where: { companyId: companyIds } });
  await Receivable.destroy({ where: { companyId: companyIds } });
  await removeSales({ companyId: companyIds });
  await Project.destroy({ where: { companyId: companyIds } });
  await Client.destroy({ where: { companyId: companyIds } });
  await CompanySequence.destroy({ where: { companyId: companyIds } });
  await ExchangeRate.destroy({ where: { companyId: nexoon.id } });
  await CompanyCurrency.destroy({ where: { companyId: nexoon.id } });
  await CompanyCurrency.bulkCreate(originalCurrencies);
  await CompanySetting.update({ defaultPaymentTermsDays: originalTerms }, { where: { companyId: nexoon.id } });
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

async function newClient(extra = {}) {
  return Client.create({ companyId: nexoon.id, type: 'company', name: `Cliente ${randomUUID().slice(0, 6)}`, status: 'client', ...extra });
}

async function draft(extra = {}) {
  const client = extra.clientId ? null : await newClient();
  const res = await api('post', '/receivables').send({
    clientId: client?.id, categoryId: income.id, concept: 'Desarrollo del portal', subtotal: '1000000', taxAmount: '190000', ...extra,
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}

describe('Cuentas por cobrar: borradores', () => {
  it('crea el borrador con total calculado, vencimiento por plazo y moneda base', async () => {
    const res = await api('post', '/receivables').send({
      clientId: (await newClient()).id, categoryId: income.id, concept: 'Anticipo', subtotal: 1000.5, taxAmount: '190.10', total: '1',
    });
    assert.equal(res.status, 201);
    const data = res.body.data;
    assert.equal(data.status, 'draft');
    assert.equal(data.code, null);
    assert.equal(data.subtotal, '1000.50');
    assert.equal(data.taxAmount, '190.10');
    assert.equal(data.total, '1190.60'); // lo calcula el servidor: ignora el total enviado
    assert.equal(data.balance, '1190.60');
    assert.equal(data.issueDate, today);
    assert.equal(data.dueDate, addDays(today, 30));
    assert.equal(data.currencyCode, nexoon.baseCurrency);
    assert.equal(data.exchangeRate, null);
    assert.equal(data.isOverdue, false);

    const log = await AuditLog.findOne({ where: { entityId: data.id, action: 'receivable.created' } });
    assert.ok(log);
  });

  it('valida importes, fechas, cliente, proyecto, categoría y moneda', async () => {
    const client = await newClient();
    const ok = { clientId: client.id, categoryId: income.id, concept: 'Servicio', subtotal: '100' };
    const err = async (body, field, status = 422) => {
      const res = await api('post', '/receivables').send({ ...ok, ...body });
      assert.equal(res.status, status, `${field}: ${JSON.stringify(res.body)}`);
      assert.ok(res.body.error.details.some((d) => d.field === field), `${field}: ${JSON.stringify(res.body.error.details)}`);
    };
    await err({ subtotal: '-5' }, 'subtotal');
    await err({ subtotal: '10.555' }, 'subtotal');
    await err({ subtotal: '0', taxAmount: '0' }, 'subtotal');
    await err({ issueDate: '2026-11-10', dueDate: '2026-11-09' }, 'dueDate');
    await err({ clientId: randomUUID() }, 'clientId');
    await err({ clientId: (await newClient({ archivedAt: new Date() })).id }, 'clientId');
    await err({ categoryId: expense.id }, 'categoryId');
    await err({ currencyCode: 'JPY' }, 'currencyCode');

    // Fase 32: el cliente debe haber comprado el proyecto (venta no cancelada).
    const otherClientProject = await Project.create({ companyId: nexoon.id, code: `T-${randomUUID().slice(0, 6)}`, name: 'De otro', category: 'other', currencyCode: 'COP' });
    await sellProject(otherClientProject, (await newClient()).id);
    await err({ projectId: otherClientProject.id }, 'projectId');

    const ownProject = await Project.create({ companyId: nexoon.id, code: `T-${randomUUID().slice(0, 6)}`, name: 'Propio', category: 'other', currencyCode: 'COP' });
    await sellProject(ownProject, client.id);
    const internal = await Project.create({ companyId: nexoon.id, code: `T-${randomUUID().slice(0, 6)}`, name: 'Interno', category: 'other', currencyCode: 'COP' });
    assert.equal((await api('post', '/receivables').send({ ...ok, projectId: ownProject.id })).body.data.project.id, ownProject.id);
    await err({ projectId: internal.id }, 'projectId');
    // Una venta cancelada ya no habilita al cliente.
    const cancelled = await Project.create({ companyId: nexoon.id, code: `T-${randomUUID().slice(0, 6)}`, name: 'Cancelado', category: 'other', currencyCode: 'COP' });
    await sellProject(cancelled, client.id, { status: 'cancelled' });
    await err({ projectId: cancelled.id }, 'projectId');
  });

  it('edita el borrador recalculando el total y lo elimina con auditoría', async () => {
    const doc = await draft();
    const res = await api('patch', `/receivables/${doc.id}`).send({ subtotal: '2000000', concept: 'Desarrollo fase 2' });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.total, '2190000.00');
    assert.equal(res.body.data.concept, 'Desarrollo fase 2');
    const log = await AuditLog.findOne({ where: { entityId: doc.id, action: 'receivable.updated' } });
    assert.equal(log.oldValues.total, '1190000.00');
    assert.equal(log.newValues.total, '2190000.00');

    assert.equal((await api('patch', `/receivables/${doc.id}`).send({ issueDate: '2026-12-01', dueDate: '2026-11-30' })).status, 422);

    assert.equal((await api('delete', `/receivables/${doc.id}`)).status, 204);
    assert.equal(await Receivable.count({ where: { id: doc.id } }), 0);
    assert.ok(await AuditLog.findOne({ where: { entityId: doc.id, action: 'receivable.deleted' } }));
  });
});

describe('Cuentas por cobrar: emisión y anulación', () => {
  it('emitir asigna código consecutivo, tasa 1 en moneda base y bloquea los importes', async () => {
    const a = await draft();
    const b = await draft();
    const first = await api('post', `/receivables/${a.id}/issue`).send({});
    const second = await api('post', `/receivables/${b.id}/issue`).send({});
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.match(first.body.data.code, /^CXC-\d{4,}$/);
    const n = (code) => Number(code.replace(/\D/g, ''));
    assert.equal(n(second.body.data.code), n(first.body.data.code) + 1);
    assert.equal(first.body.data.status, 'issued');
    assert.equal(first.body.data.exchangeRate, '1.000000');
    assert.equal(first.body.data.totalBase, '1190000.00');
    assert.ok(first.body.data.issuedBy);

    assert.equal((await api('post', `/receivables/${a.id}/issue`).send({})).status, 409);
    const blocked = await api('patch', `/receivables/${a.id}`).send({ subtotal: '5' });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.error.details[0].field, 'subtotal');
    assert.equal((await api('delete', `/receivables/${a.id}`)).status, 409);

    // Lo único corregible después de emitir: número de factura externa y notas.
    const fixed = await api('patch', `/receivables/${a.id}`).send({ externalInvoiceNumber: 'FE-1203', notes: 'Enviada por correo' });
    assert.equal(fixed.status, 200);
    assert.equal(fixed.body.data.externalInvoiceNumber, 'FE-1203');
  });

  it('en otra moneda usa la tasa registrada, o la escrita, y exige una si no hay', async () => {
    const usd = await draft({ currencyCode: 'USD', subtotal: '100.00', taxAmount: '0', issueDate: '2026-10-15', dueDate: '2026-10-30' });
    const missing = await api('post', `/receivables/${usd.id}/issue`).send({});
    assert.equal(missing.status, 422);
    assert.equal(missing.body.error.details[0].field, 'exchangeRate');

    await ExchangeRate.create({ companyId: nexoon.id, currencyCode: 'USD', baseCurrency: 'COP', rate: '4000.123456', effectiveDate: '2026-10-01' });
    await ExchangeRate.create({ companyId: nexoon.id, currencyCode: 'USD', baseCurrency: 'COP', rate: '9999', effectiveDate: '2026-10-20' }); // posterior: no aplica
    const issued = await api('post', `/receivables/${usd.id}/issue`).send({});
    assert.equal(issued.status, 200);
    assert.equal(issued.body.data.exchangeRate, '4000.123456');
    assert.equal(issued.body.data.totalBase, '400012.35');
    const log = await AuditLog.findOne({ where: { entityId: usd.id, action: 'receivable.issued' } });
    assert.equal(log.newValues.rateSource, 'registered');

    const manual = await draft({ currencyCode: 'USD', subtotal: '33.33', taxAmount: '0' });
    const res = await api('post', `/receivables/${manual.id}/issue`).send({ exchangeRate: '3950.5' });
    assert.equal(res.body.data.exchangeRate, '3950.500000');
    assert.equal(res.body.data.totalBase, '131670.17'); // 33.33 × 3950.5 = 131670.165 → redondeo

    const cop = await draft();
    assert.equal((await api('post', `/receivables/${cop.id}/issue`).send({ exchangeRate: '2' })).status, 422);
    assert.equal((await api('post', `/receivables/${cop.id}/issue`).send({ exchangeRate: '0' })).status, 422);
  });

  it('al emitir revalida: un cliente archivado después del borrador bloquea la emisión', async () => {
    const client = await newClient();
    const doc = await draft({ clientId: client.id });
    await client.update({ archivedAt: new Date() });
    const res = await api('post', `/receivables/${doc.id}/issue`).send({});
    assert.equal(res.status, 422);
    assert.equal(res.body.error.details[0].field, 'clientId');
    assert.equal((await Receivable.findByPk(doc.id)).code, null); // no consumió número a la vista
  });

  it('anular exige finance.void, motivo y que no tenga pagos', async () => {
    const doc = await draft();
    assert.equal((await api('post', `/receivables/${doc.id}/void`, 'owner').send({ reason: 'Error de digitación' })).status, 409); // borrador
    await api('post', `/receivables/${doc.id}/issue`).send({});

    assert.equal((await api('post', `/receivables/${doc.id}/void`, 'finance').send({ reason: 'Error de digitación' })).status, 403);
    assert.equal((await api('post', `/receivables/${doc.id}/void`, 'owner').send({ reason: 'no' })).status, 422);

    await Receivable.update({ amountPaid: '100.00', status: 'partially_paid' }, { where: { id: doc.id } });
    assert.equal((await api('post', `/receivables/${doc.id}/void`, 'owner').send({ reason: 'Error de digitación' })).status, 409);
    await Receivable.update({ amountPaid: '0', status: 'issued' }, { where: { id: doc.id } });

    const res = await api('post', `/receivables/${doc.id}/void`, 'owner').send({ reason: 'Error de digitación' });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.status, 'void');
    assert.equal(res.body.data.voidReason, 'Error de digitación');
    assert.ok(res.body.data.voidedBy);
    assert.equal(res.body.data.isOverdue, false);
    assert.equal((await api('patch', `/receivables/${doc.id}`).send({ notes: 'x' })).status, 409);
    assert.ok(await AuditLog.findOne({ where: { entityId: doc.id, action: 'receivable.voided' } }));
  });
});

describe('Cuentas por cobrar: consulta y permisos', () => {
  it('lista con filtros de estado (abiertas, vencidas), cliente, fechas y búsqueda', async () => {
    const client = await newClient();
    const overdue = await draft({ clientId: client.id, issueDate: '2026-01-10', dueDate: '2026-02-10', concept: 'Mantenimiento enero' });
    await api('post', `/receivables/${overdue.id}/issue`).send({});
    const pending = await draft({ clientId: client.id, concept: 'Mantenimiento actual' });
    await api('post', `/receivables/${pending.id}/issue`).send({});
    await draft({ clientId: client.id, concept: 'Borrador suelto' });

    const all = await api('get', `/receivables?clientId=${client.id}`);
    assert.equal(all.body.meta.total, 3);
    const open = await api('get', `/receivables?clientId=${client.id}&status=open`);
    assert.equal(open.body.meta.total, 2);
    const late = await api('get', `/receivables?clientId=${client.id}&status=overdue`);
    assert.equal(late.body.meta.total, 1);
    assert.equal(late.body.data[0].isOverdue, true);
    assert.ok(late.body.data[0].daysOverdue > 200);
    assert.equal((await api('get', `/receivables?clientId=${client.id}&issueFrom=2026-01-01&issueTo=2026-01-31`)).body.meta.total, 1);
    assert.equal((await api('get', `/receivables?clientId=${client.id}&search=suelto`)).body.meta.total, 1);
    const byDue = await api('get', `/receivables?clientId=${client.id}&sort=dueDate`);
    assert.equal(byDue.body.data[0].id, overdue.id);
    assert.equal((await api('get', '/receivables?status=perdida')).status, 422);
  });

  it('respeta permisos: sin finanzas 403, auxiliar crea pero no edita ni emite', async () => {
    assert.equal((await api('get', '/receivables', 'pm')).status, 403);
    const res = await api('post', '/receivables', 'aux').send({ clientId: (await newClient()).id, categoryId: income.id, concept: 'Del auxiliar', subtotal: '50' });
    assert.equal(res.status, 201);
    assert.equal((await api('patch', `/receivables/${res.body.data.id}`, 'aux').send({ concept: 'Cambio' })).status, 403);
    assert.equal((await api('delete', `/receivables/${res.body.data.id}`, 'aux')).status, 403);
    assert.equal((await api('post', `/receivables/${res.body.data.id}/issue`, 'aux').send({})).status, 403);
    assert.equal((await api('get', `/receivables/${res.body.data.id}`, 'aux')).status, 200);
  });

  it('no expone ni acepta datos de otra empresa', async () => {
    const company = await Company.create({ name: 'Ajena', slug: `ajena-${randomUUID().slice(0, 8)}` });
    otherCompanies.push(company);
    const foreignClient = await Client.create({ companyId: company.id, type: 'company', name: 'Cliente ajeno', status: 'client' });
    const foreign = await Receivable.create({
      companyId: company.id, clientId: foreignClient.id, categoryId: income.id, concept: 'Ajena', issueDate: today, dueDate: today,
      currencyCode: 'COP', subtotal: '10', taxAmount: '0', total: '10',
    });
    assert.equal((await api('get', `/receivables/${foreign.id}`)).status, 404);
    assert.equal((await api('patch', `/receivables/${foreign.id}`).send({ concept: 'Mía' })).status, 404);
    assert.equal((await api('post', `/receivables/${foreign.id}/issue`).send({})).status, 404);
    assert.equal((await api('post', '/receivables').send({ clientId: foreignClient.id, categoryId: income.id, concept: 'Cruce', subtotal: '10' })).status, 422);
    await foreign.destroy();
  });

  it('la base rechaza un total que no cuadra o un pago mayor al total', async () => {
    const client = await newClient();
    const values = { companyId: nexoon.id, clientId: client.id, categoryId: income.id, concept: 'Directo', issueDate: today, dueDate: today, currencyCode: 'COP' };
    await assert.rejects(Receivable.create({ ...values, subtotal: '10', taxAmount: '1', total: '12' }));
    await assert.rejects(Receivable.create({ ...values, subtotal: '10', taxAmount: '0', total: '10', amountPaid: '11' }));
    await assert.rejects(Receivable.create({ ...values, subtotal: '10', taxAmount: '0', total: '10', status: 'issued' })); // sin código ni tasa
  });
});

describe('Cuentas por cobrar: guardar y emitir, y pagos en la ficha (14.3)', () => {
  it('crea y emite en un paso; sin finance.approve o sin tasa no queda nada a medias', async () => {
    const client = await newClient();
    const body = { clientId: client.id, categoryId: income.id, concept: 'Emitida directo', subtotal: '500', taxAmount: '95' };
    const before = await Receivable.count({ where: { clientId: client.id } });

    const denied = await api('post', '/receivables', 'aux').send({ ...body, issue: true });
    assert.equal(denied.status, 403);
    const noRate = await api('post', '/receivables').send({ ...body, currencyCode: 'USD', issueDate: '2026-09-01', issue: true });
    assert.equal(noRate.status, 422);
    assert.equal(noRate.body.error.details[0].field, 'exchangeRate');
    assert.equal(await Receivable.count({ where: { clientId: client.id } }), before);

    const res = await api('post', '/receivables').send({ ...body, issue: true });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.data.status, 'issued');
    assert.match(res.body.data.code, /^CXC-/);
    const usd = await api('post', '/receivables').send({ ...body, currencyCode: 'USD', issue: true, exchangeRate: '4000' });
    assert.equal(usd.body.data.exchangeRate, '4000.000000');
    assert.equal(usd.body.data.totalBase, '2380000.00');
    assert.ok(await AuditLog.findOne({ where: { entityId: res.body.data.id, action: 'receivable.issued' } }));

    // Sin issue sigue siendo borrador (y la tasa enviada se ignora).
    const draft = await api('post', '/receivables').send({ ...body, exchangeRate: '9' });
    assert.equal(draft.body.data.status, 'draft');
    assert.equal(draft.body.data.exchangeRate, null);
  });

  it('la ficha muestra los pagos aplicados (no los borradores; los anulados quedan marcados)', async () => {
    const client = await newClient();
    const doc = await draft({ clientId: client.id });
    await api('post', `/receivables/${doc.id}/issue`).send({});
    assert.deepEqual((await api('get', `/receivables/${doc.id}`)).body.data.payments, []);

    const account = await FinancialAccount.create({ companyId: nexoon.id, name: `Banco ${randomUUID().slice(0, 4)}`, type: 'bank', currencyCode: 'COP', openingDate: '2026-01-01' });
    const pay = async (amount) => {
      const created = await api('post', '/payments').send({ direction: 'incoming', clientId: client.id, financialAccountId: account.id, amount, allocations: [{ documentId: doc.id, amount }] });
      return created.body.data;
    };
    const confirmedPayment = (await api('post', `/payments/${(await pay('100000')).id}/confirm`).send({})).body.data;
    await pay('5000'); // borrador: no aparece

    let detail = (await api('get', `/receivables/${doc.id}`)).body.data;
    assert.equal(detail.payments.length, 1);
    assert.equal(detail.payments[0].amount, '100000.00');
    assert.equal(detail.payments[0].payment.code, confirmedPayment.code);
    assert.equal(detail.payments[0].payment.account.id, account.id);
    assert.equal(detail.status, 'partially_paid');

    await api('post', `/payments/${confirmedPayment.id}/void`, 'owner').send({ reason: 'Consignación devuelta' });
    detail = (await api('get', `/receivables/${doc.id}`)).body.data;
    assert.equal(detail.payments[0].status, 'void');
    assert.equal(detail.payments[0].payment.status, 'void');
    assert.equal(detail.status, 'issued');
  });
});
