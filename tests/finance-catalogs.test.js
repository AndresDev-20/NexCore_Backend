'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const {
  sequelize, Company, Category, CompanyCurrency, Vendor, FinancialAccount, AuditLog,
  Role, Permission, RolePermission, UserRole,
} = require('../src/api/models');
const { todayIn, addDays } = require('../src/utils/dates');
const { nitCheckDigit } = require('../src/utils/nit');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const trackedUsers = [];
const customRoleIds = [];
const tokens = {};
const otherCompanies = [];
let nexoon;
let today;
let expenseCategory;
let incomeCategory;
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
  expenseCategory = await Category.findOne({ where: { companyId: nexoon.id, type: 'expense', isActive: true } });
  incomeCategory = await Category.findOne({ where: { companyId: nexoon.id, type: 'income', isActive: true } });
  await loginAs('finance', 'finance'); // finance.read/create/update/approve
  await loginAs('project_manager', 'pm'); // sin finanzas
  await loginAs(await customRole('auxiliar', ['finance.read', 'finance.create']), 'aux'); // registra, no aprueba ni edita
});

after(async () => {
  const companyIds = [nexoon.id, ...otherCompanies.map((c) => c.id)];
  await FinancialAccount.destroy({ where: { companyId: companyIds } });
  await Vendor.destroy({ where: { companyId: companyIds } });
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

function randomNit() {
  const taxId = String(Math.floor(800_000_000 + Math.random() * 199_999_999));
  return { taxIdType: 'NIT', taxId, taxIdDv: nitCheckDigit(taxId) };
}

async function otherCompany() {
  const company = await Company.create({ name: 'Ajena', slug: `ajena-${randomUUID().slice(0, 8)}` });
  otherCompanies.push(company);
  return company;
}

/* ------------------------------------------------------------------ */

describe('Tarea 13.1 — proveedores', () => {
  it('crea con NIT válido y categoría de gasto habitual; audita', async () => {
    const res = await api('post', '/vendors').send({ name: 'Hostinger International', ...randomNit(), defaultCategoryId: expenseCategory.id, email: 'Billing@Hostinger.com' });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.status, 'active');
    assert.equal(res.body.data.email, 'billing@hostinger.com');
    assert.equal(res.body.data.defaultCategory.id, expenseCategory.id);
    assert.ok(await AuditLog.findOne({ where: { action: 'vendor.created', entityId: res.body.data.id } }));
  });

  it('valida el NIT, no repite la identificación y exige categoría de gasto', async () => {
    const nit = randomNit();
    const wrongDv = await api('post', '/vendors').send({ name: 'Proveedor', taxIdType: 'NIT', taxId: nit.taxId, taxIdDv: String((Number(nit.taxIdDv) + 1) % 10) });
    assert.equal(wrongDv.status, 422);
    assert.equal(wrongDv.body.error.details[0].field, 'taxIdDv');

    assert.equal((await api('post', '/vendors').send({ name: 'Primero', ...nit })).status, 201);
    const duplicate = await api('post', '/vendors').send({ name: 'Segundo', ...nit });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.error.details[0].field, 'taxId');

    const income = await api('post', '/vendors').send({ name: 'Con ingreso', defaultCategoryId: incomeCategory.id });
    assert.equal(income.status, 422);
    assert.equal(income.body.error.details[0].field, 'defaultCategoryId');
  });

  it('archivado no se edita ni aparece por defecto; la búsqueda encuentra por nombre o identificación', async () => {
    const nit = randomNit();
    const vendor = (await api('post', '/vendors').send({ name: 'Licencias Adobe', ...nit })).body.data;
    assert.equal((await api('get', `/vendors?search=${nit.taxId}`)).body.data[0].id, vendor.id);

    await api('post', `/vendors/${vendor.id}/archive`);
    assert.equal((await api('patch', `/vendors/${vendor.id}`).send({ city: 'Bogotá' })).status, 409);
    assert.equal((await api('get', '/vendors?search=Licencias%20Adobe')).body.data.length, 0);
    assert.equal((await api('get', '/vendors?search=Licencias%20Adobe&archived=true')).body.data.length, 1);
    assert.equal((await api('post', `/vendors/${vendor.id}/unarchive`)).body.data.isArchived, false);
  });

  it('permisos y aislamiento', async () => {
    const vendor = (await api('post', '/vendors', 'aux').send({ name: 'Proveedor del auxiliar' })).body.data;
    assert.ok(vendor.id, 'con finance.create registra');
    assert.equal((await api('patch', `/vendors/${vendor.id}`, 'aux').send({ city: 'Cali' })).status, 403, 'editar exige finance.update');
    assert.equal((await api('get', '/vendors', 'pm')).status, 403);

    const company = await otherCompany();
    const foreign = await Vendor.create({ companyId: company.id, name: 'Proveedor ajeno' });
    assert.equal((await api('get', `/vendors/${foreign.id}`)).status, 404);
    assert.equal((await api('patch', `/vendors/${foreign.id}`).send({ city: 'X' })).status, 404);
  });
});

describe('Tarea 13.1 — cuentas financieras', () => {
  it('crea una cuenta bancaria en la moneda base con los últimos 4 dígitos', async () => {
    const res = await api('post', '/financial-accounts').send({
      name: 'Bancolombia ahorros', type: 'bank', bankName: 'Bancolombia', accountLast4: '4821', openingBalance: '12500000.50', openingDate: addDays(today, -30),
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.currencyCode, 'COP');
    assert.equal(res.body.data.accountLast4, '4821');
    assert.equal(res.body.data.openingBalance, '12500000.50');
    assert.equal(res.body.data.isActive, true);
    assert.ok(await AuditLog.findOne({ where: { action: 'financial_account.created', entityId: res.body.data.id } }));
  });

  it('nunca acepta el número completo de la cuenta', async () => {
    for (const accountLast4 of ['123456789012', '12345', 'abcd', '12']) {
      const res = await api('post', '/financial-accounts').send({ name: `Cuenta ${accountLast4}`, type: 'bank', accountLast4 });
      assert.equal(res.status, 422, `debería rechazar "${accountLast4}"`);
      assert.equal(res.body.error.details[0].field, 'accountLast4');
    }
  });

  it('valida moneda activa, fecha no futura, saldo y nombre único; admite saldo negativo (sobregiro)', async () => {
    await CompanyCurrency.upsert({ companyId: nexoon.id, currencyCode: 'EUR', isActive: false });
    assert.equal((await api('post', '/financial-accounts').send({ name: 'Cuenta EUR', type: 'bank', currencyCode: 'EUR' })).status, 422);
    assert.equal((await api('post', '/financial-accounts').send({ name: 'Futura', type: 'cash', openingDate: addDays(today, 2) })).status, 422);
    assert.equal((await api('post', '/financial-accounts').send({ name: 'Mal saldo', type: 'cash', openingBalance: '1.000,50' })).status, 422);

    const overdraft = await api('post', '/financial-accounts').send({ name: 'Tarjeta corporativa', type: 'other', openingBalance: '-350000' });
    assert.equal(overdraft.status, 201);
    assert.equal(overdraft.body.data.openingBalance, '-350000.00');

    await CompanyCurrency.upsert({ companyId: nexoon.id, currencyCode: 'USD', isActive: true });
    assert.equal((await api('post', '/financial-accounts').send({ name: 'Payoneer', type: 'digital_wallet', currencyCode: 'usd' })).body.data.currencyCode, 'USD');

    const duplicate = await api('post', '/financial-accounts').send({ name: 'Payoneer', type: 'digital_wallet' });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.error.details[0].field, 'name');
  });

  it('desactivar la saca de la lista por defecto; un saldo equivalente no es un cambio', async () => {
    const account = (await api('post', '/financial-accounts').send({ name: 'Caja menor', type: 'cash', openingBalance: '200000' })).body.data;

    await api('patch', `/financial-accounts/${account.id}`).send({ openingBalance: '200000.00' });
    assert.equal(await AuditLog.count({ where: { entityId: account.id, action: 'financial_account.updated' } }), 0);

    const off = await api('patch', `/financial-accounts/${account.id}`).send({ isActive: false });
    assert.equal(off.body.data.isActive, false);
    assert.ok(await AuditLog.findOne({ where: { entityId: account.id, action: 'financial_account.deactivated' } }));
    assert.ok(!(await api('get', '/financial-accounts')).body.data.some((a) => a.id === account.id));
    assert.ok((await api('get', '/financial-accounts?includeInactive=true')).body.data.some((a) => a.id === account.id));
  });

  it('crear y editar cuentas exige finance.approve; leer exige finance.read; otra empresa 404', async () => {
    assert.equal((await api('post', '/financial-accounts', 'aux').send({ name: 'No autorizada', type: 'cash' })).status, 403);
    assert.equal((await api('get', '/financial-accounts', 'aux')).status, 200);
    assert.equal((await api('get', '/financial-accounts', 'pm')).status, 403);

    const company = await otherCompany();
    const foreign = await FinancialAccount.create({ companyId: company.id, name: 'Ajena', type: 'cash', currencyCode: 'COP', openingDate: today });
    assert.equal((await api('get', `/financial-accounts/${foreign.id}`)).status, 404);
    assert.equal((await api('patch', `/financial-accounts/${foreign.id}`).send({ name: 'Mía' })).status, 404);
  });
});
