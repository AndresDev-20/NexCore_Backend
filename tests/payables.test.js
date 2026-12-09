'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const {
  sequelize, Company, CompanySetting, CompanySequence, CompanyCurrency, Category, Client, Vendor, Project, Payable,
  ExchangeRate, AuditLog,
} = require('../src/api/models');
const { todayIn, addDays } = require('../src/utils/dates');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const trackedUsers = [];
const tokens = {};
const otherCompanies = [];
let nexoon;
let today;
let income;
let expense;
let originalCurrencies = [];
let originalTerms;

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
  await CompanySetting.update({ defaultPaymentTermsDays: 15 }, { where: { companyId: nexoon.id } });
  income = await Category.findOne({ where: { companyId: nexoon.id, type: 'income', isActive: true } });
  expense = await Category.findOne({ where: { companyId: nexoon.id, type: 'expense', isActive: true } });
  await CompanyCurrency.upsert({ companyId: nexoon.id, currencyCode: 'USD', isActive: true });
  await loginAs('finance', 'finance');
  await loginAs('superadmin', 'owner');
  await loginAs('developer', 'developer');
});

after(async () => {
  const companyIds = [nexoon.id, ...otherCompanies.map((c) => c.id)];
  await Payable.destroy({ where: { companyId: companyIds } });
  await Project.destroy({ where: { companyId: companyIds } });
  await Client.destroy({ where: { companyId: companyIds } });
  await Vendor.destroy({ where: { companyId: companyIds } });
  await CompanySequence.destroy({ where: { companyId: companyIds } });
  await ExchangeRate.destroy({ where: { companyId: nexoon.id } });
  await CompanyCurrency.destroy({ where: { companyId: nexoon.id } });
  await CompanyCurrency.bulkCreate(originalCurrencies);
  await CompanySetting.update({ defaultPaymentTermsDays: originalTerms }, { where: { companyId: nexoon.id } });
  await AuditLog.destroy({ where: { companyId: nexoon.id } });
  await removeTestUsers(trackedUsers);
  await Company.destroy({ where: { id: otherCompanies.map((c) => c.id) } });
  await sequelize.close();
});

const api = (method, path, who = 'finance') =>
  request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);

async function newVendor(extra = {}) {
  return Vendor.create({ companyId: nexoon.id, name: `Proveedor ${randomUUID().slice(0, 6)}`, ...extra });
}

async function newProject(extra = {}) {
  return Project.create({ companyId: nexoon.id, code: `T-${randomUUID().slice(0, 6)}`, name: 'Proyecto', category: 'other', currencyCode: 'COP', ...extra });
}

async function draft(extra = {}) {
  const vendorId = extra.vendorId ?? (await newVendor()).id;
  const res = await api('post', '/payables').send({
    vendorId, categoryId: expense.id, concept: 'VPS mensual', subtotal: '120000', taxAmount: '22800', ...extra,
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}

describe('Cuentas por pagar', () => {
  it('crea el borrador con proveedor, total calculado y vencimiento por plazo', async () => {
    const doc = await draft();
    assert.equal(doc.status, 'draft');
    assert.equal(doc.code, null);
    assert.ok(doc.vendor.name.startsWith('Proveedor'));
    assert.equal(doc.client, undefined);
    assert.equal(doc.total, '142800.00');
    assert.equal(doc.dueDate, addDays(today, 15));
    assert.ok(await AuditLog.findOne({ where: { entityId: doc.id, action: 'payable.created' } }));
  });

  it('valida proveedor, categoría de gasto y proyecto', async () => {
    const vendor = await newVendor();
    const ok = { vendorId: vendor.id, categoryId: expense.id, concept: 'Licencia', subtotal: '50' };
    const err = async (body, field) => {
      const res = await api('post', '/payables').send({ ...ok, ...body });
      assert.equal(res.status, 422, `${field}: ${JSON.stringify(res.body)}`);
      assert.ok(res.body.error.details.some((d) => d.field === field), JSON.stringify(res.body.error.details));
    };
    await err({ vendorId: undefined }, 'vendorId');
    await err({ vendorId: randomUUID() }, 'vendorId');
    await err({ vendorId: (await newVendor({ archivedAt: new Date() })).id }, 'vendorId');
    await err({ categoryId: income.id }, 'categoryId');
    await err({ projectId: randomUUID() }, 'projectId');

    // Costo de proyecto: sirve un proyecto de cualquier cliente o interno.
    const clientProject = await newProject({ clientId: (await Client.create({ companyId: nexoon.id, type: 'company', name: 'Cliente X', status: 'client' })).id });
    const res = await api('post', '/payables').send({ ...ok, projectId: clientProject.id });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.project.id, clientProject.id);
    assert.equal((await api('get', `/payables?projectId=${clientProject.id}`)).body.meta.total, 1);
  });

  it('emitir asigna CXP consecutivo y tasa; después solo cambian notas y factura', async () => {
    const a = await draft();
    const b = await draft();
    const first = await api('post', `/payables/${a.id}/issue`).send({});
    const second = await api('post', `/payables/${b.id}/issue`).send({});
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.match(first.body.data.code, /^CXP-\d{4,}$/);
    const n = (code) => Number(code.replace(/\D/g, ''));
    assert.equal(n(second.body.data.code), n(first.body.data.code) + 1);
    assert.equal(first.body.data.exchangeRate, '1.000000');
    assert.equal(first.body.data.totalBase, '142800.00');

    assert.equal((await api('patch', `/payables/${a.id}`).send({ vendorId: (await newVendor()).id })).status, 409);
    assert.equal((await api('delete', `/payables/${a.id}`)).status, 409);
    assert.equal((await api('patch', `/payables/${a.id}`).send({ externalInvoiceNumber: 'HST-88' })).status, 200);

    const usd = await draft({ currencyCode: 'USD', subtotal: '12.00', taxAmount: '0' });
    assert.equal((await api('post', `/payables/${usd.id}/issue`).send({})).status, 422); // sin tasa registrada
    const issued = await api('post', `/payables/${usd.id}/issue`).send({ exchangeRate: '4100' });
    assert.equal(issued.body.data.totalBase, '49200.00');
  });

  it('no registra dos veces la misma factura del mismo proveedor (salvo anulada)', async () => {
    const vendor = await newVendor();
    const doc = await draft({ vendorId: vendor.id, externalInvoiceNumber: 'FV-100' });
    const dup = await api('post', '/payables').send({ vendorId: vendor.id, categoryId: expense.id, concept: 'Repetida', subtotal: '10', externalInvoiceNumber: 'FV-100' });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error.details[0].field, 'externalInvoiceNumber');

    // Otro proveedor puede tener una factura con el mismo número.
    await draft({ externalInvoiceNumber: 'FV-100' });

    // Si la anterior se anula, la factura se puede volver a registrar.
    await api('post', `/payables/${doc.id}/issue`).send({});
    assert.equal((await api('post', `/payables/${doc.id}/void`, 'owner').send({ reason: 'Valor equivocado' })).status, 200);
    await draft({ vendorId: vendor.id, externalInvoiceNumber: 'FV-100' });

    // Editar un borrador hacia una factura ya registrada también choca.
    const other = await draft({ vendorId: vendor.id });
    assert.equal((await api('patch', `/payables/${other.id}`).send({ externalInvoiceNumber: 'FV-100' })).status, 409);
  });

  it('anular: finance.void, motivo y sin pagos; lista vencidas', async () => {
    const vendor = await newVendor();
    const late = await draft({ vendorId: vendor.id, issueDate: '2026-03-01', dueDate: '2026-03-15' });
    await api('post', `/payables/${late.id}/issue`).send({});
    assert.equal((await api('post', `/payables/${late.id}/void`).send({ reason: 'Duplicada' })).status, 403);

    const overdue = await api('get', `/payables?vendorId=${vendor.id}&status=overdue`);
    assert.equal(overdue.body.meta.total, 1);
    assert.equal(overdue.body.data[0].isOverdue, true);

    await Payable.update({ amountPaid: '1.00', status: 'partially_paid' }, { where: { id: late.id } });
    assert.equal((await api('post', `/payables/${late.id}/void`, 'owner').send({ reason: 'Duplicada' })).status, 409);
    await Payable.update({ amountPaid: '0', status: 'issued' }, { where: { id: late.id } });
    const voided = await api('post', `/payables/${late.id}/void`, 'owner').send({ reason: 'Duplicada' });
    assert.equal(voided.body.data.status, 'void');
    assert.ok(await AuditLog.findOne({ where: { entityId: late.id, action: 'payable.voided' } }));
  });

  it('status=incurred lista solo las causadas: sin borradores ni anuladas (Fase 31)', async () => {
    const vendor = await newVendor();
    await draft({ vendorId: vendor.id });
    const issued = await draft({ vendorId: vendor.id });
    await api('post', `/payables/${issued.id}/issue`).send({});
    const voided = await draft({ vendorId: vendor.id });
    await api('post', `/payables/${voided.id}/issue`).send({});
    await api('post', `/payables/${voided.id}/void`, 'owner').send({ reason: 'Prueba' });

    const res = await api('get', `/payables?vendorId=${vendor.id}&status=incurred`);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.map((d) => d.id), [issued.id]);
  });

  it('permisos y aislamiento entre empresas', async () => {
    assert.equal((await api('get', '/payables', 'developer')).status, 403);

    const company = await Company.create({ name: 'Ajena', slug: `ajena-${randomUUID().slice(0, 8)}` });
    otherCompanies.push(company);
    const foreignVendor = await Vendor.create({ companyId: company.id, name: 'Proveedor ajeno' });
    const foreign = await Payable.create({
      companyId: company.id, vendorId: foreignVendor.id, categoryId: expense.id, concept: 'Ajena', issueDate: today, dueDate: today,
      currencyCode: 'COP', subtotal: '10', taxAmount: '0', total: '10',
    });
    assert.equal((await api('get', `/payables/${foreign.id}`)).status, 404);
    assert.equal((await api('delete', `/payables/${foreign.id}`)).status, 404);
    assert.equal((await api('post', '/payables').send({ vendorId: foreignVendor.id, categoryId: expense.id, concept: 'Cruce', subtotal: '10' })).status, 422);
    await foreign.destroy();
  });
});
