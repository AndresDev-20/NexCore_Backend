'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const { sequelize, Company, Category, PaymentMethod, AuditLog } = require('../src/api/models');
const { DEFAULT_CATEGORIES, DEFAULT_PAYMENT_METHODS } = require('../src/constants/catalogs');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const createdUsers = [];
const tokens = {};
let nexoon;

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  for (const role of ['superadmin', 'finance', 'developer']) {
    const entry = await createTestUser({ role });
    createdUsers.push(entry);
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ identifier: entry.user.username, password: entry.password });
    tokens[role] = res.body.data.accessToken;
  }
});

after(async () => {
  // Borra lo creado por las pruebas (subcategorías primero) y restaura el estado inicial.
  await Category.destroy({ where: { companyId: nexoon.id, isSystem: false, parentId: { [require('sequelize').Op.ne]: null } } });
  await Category.destroy({ where: { companyId: nexoon.id, isSystem: false } });
  await Category.update({ isActive: true }, { where: { companyId: nexoon.id } });
  await PaymentMethod.destroy({ where: { companyId: nexoon.id, isSystem: false } });
  await PaymentMethod.update({ isActive: true }, { where: { companyId: nexoon.id } });
  await AuditLog.destroy({ where: { companyId: nexoon.id } });
  await removeTestUsers(createdUsers);
  await sequelize.close();
});

const api = (method, path, role = 'superadmin') =>
  request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[role]}`);

const unique = (label) => `${label} ${randomUUID().slice(0, 6)}`;

/* ------------------------------------------------------------------ */

describe('Tarea 5.3 — categorías iniciales', () => {
  it('existen las categorías aprobadas de ingresos y gastos, en su orden', async () => {
    const income = await api('get', '/categories?type=income', 'finance');
    const expense = await api('get', '/categories?type=expense', 'finance');

    assert.equal(income.status, 200);
    assert.deepEqual(income.body.data.map((c) => c.name), DEFAULT_CATEGORIES.income);
    assert.deepEqual(expense.body.data.map((c) => c.name), DEFAULT_CATEGORIES.expense);
    assert.ok(income.body.data.every((c) => c.isSystem && Array.isArray(c.children)));
  });

  it('"Anticipos" y "Entregas" no son categorías', async () => {
    const res = await api('get', '/categories', 'finance');
    const names = res.body.data.map((c) => c.name);
    assert.ok(!names.includes('Anticipos'));
    assert.ok(!names.includes('Entregas'));
  });

  it('sin settings.read responde 403', async () => {
    assert.equal((await api('get', '/categories', 'developer')).status, 403);
  });
});

describe('Tarea 5.3 — crear categorías y subcategorías', () => {
  it('crea una categoría de primer nivel al final del orden y audita', async () => {
    const name = unique('Capacitaciones');
    const res = await api('post', '/categories').send({ type: 'income', name: `  ${name}  ` });

    assert.equal(res.status, 201);
    assert.equal(res.body.data.name, name);
    assert.equal(res.body.data.parentId, null);
    assert.equal(res.body.data.isSystem, false);
    assert.ok(res.body.data.sortOrder > 50);

    assert.ok(await AuditLog.findOne({ where: { action: 'category.created', entityId: res.body.data.id } }));
  });

  it('una subcategoría hereda el tipo del padre y aparece en el árbol', async () => {
    const parent = (await api('get', '/categories?type=expense', 'finance')).body.data.find((c) => c.name === 'VPS');
    const res = await api('post', '/categories').send({ parentId: parent.id, name: 'Hostinger KVM' });

    assert.equal(res.status, 201);
    assert.equal(res.body.data.type, 'expense');

    const tree = (await api('get', '/categories?type=expense', 'finance')).body.data;
    assert.ok(tree.find((c) => c.id === parent.id).children.some((c) => c.name === 'Hostinger KVM'));
  });

  it('no permite un tercer nivel', async () => {
    const parent = (await api('get', '/categories?type=expense', 'finance')).body.data.find((c) => c.name === 'Dominios');
    const child = await api('post', '/categories').send({ parentId: parent.id, name: '.co' });
    const grandChild = await api('post', '/categories').send({ parentId: child.body.data.id, name: 'Renovación' });

    assert.equal(grandChild.status, 422);
    assert.match(grandChild.body.error.details[0].message, /dos niveles/);
  });

  it('no permite una subcategoría de tipo distinto al padre', async () => {
    const parent = (await api('get', '/categories?type=expense', 'finance')).body.data.find((c) => c.name === 'Hosting');
    const res = await api('post', '/categories').send({ parentId: parent.id, type: 'income', name: 'Reventa' });
    assert.equal(res.status, 422);
  });

  it('no repite nombres en el mismo nivel, sin distinguir mayúsculas ni tildes', async () => {
    const res = await api('post', '/categories').send({ type: 'expense', name: 'publicidád' });
    assert.equal(res.status, 409);
    assert.match(res.body.error.message, /Ya existe/);

    // El mismo nombre sí se permite en otro tipo.
    const otherType = await api('post', '/categories').send({ type: 'income', name: 'Publicidad' });
    assert.equal(otherType.status, 201);
  });

  it('exige el tipo en primer nivel y valida el nombre', async () => {
    assert.equal((await api('post', '/categories').send({ name: 'Sin tipo' })).status, 422);
    assert.equal((await api('post', '/categories').send({ type: 'income', name: 'X' })).status, 422);
    assert.equal((await api('post', '/categories').send({ type: 'otro', name: 'Tipo malo' })).status, 422);
  });

  it('crear exige settings.manage', async () => {
    const res = await api('post', '/categories', 'finance').send({ type: 'income', name: 'Prohibida' });
    assert.equal(res.status, 403);
  });
});

describe('Tarea 5.3 — editar y desactivar categorías', () => {
  it('renombra y audita; el tipo y el padre no cambian', async () => {
    const created = await api('post', '/categories').send({ type: 'expense', name: unique('Cursos') });
    const res = await api('patch', `/categories/${created.body.data.id}`).send({
      name: 'Cursos y formación',
      type: 'income',
      parentId: randomUUID(),
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.data.name, 'Cursos y formación');
    assert.equal(res.body.data.type, 'expense');
    assert.equal(res.body.data.parentId, null);

    const log = await AuditLog.findOne({ where: { action: 'category.updated', entityId: created.body.data.id } });
    assert.deepEqual(Object.keys(log.newValues), ['name']);
  });

  it('no desactiva una categoría con subcategorías activas', async () => {
    const parent = await api('post', '/categories').send({ type: 'expense', name: unique('Viajes') });
    const child = await api('post', '/categories').send({ parentId: parent.body.data.id, name: 'Tiquetes' });

    const blocked = await api('patch', `/categories/${parent.body.data.id}`).send({ isActive: false });
    assert.equal(blocked.status, 409);
    assert.match(blocked.body.error.message, /subcategoría/);

    await api('patch', `/categories/${child.body.data.id}`).send({ isActive: false });
    const ok = await api('patch', `/categories/${parent.body.data.id}`).send({ isActive: false });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.isActive, false);

    // Con el padre inactivo, la subcategoría no se puede reactivar.
    const reactivate = await api('patch', `/categories/${child.body.data.id}`).send({ isActive: true });
    assert.equal(reactivate.status, 409);
    assert.match(reactivate.body.error.message, /categoría padre/);
  });

  it('las inactivas no aparecen por defecto, sí con includeInactive=true', async () => {
    const created = await api('post', '/categories').send({ type: 'income', name: unique('Temporal') });
    await api('patch', `/categories/${created.body.data.id}`).send({ isActive: false });

    const normal = await api('get', '/categories?type=income', 'finance');
    const all = await api('get', '/categories?type=income&includeInactive=true', 'finance');
    assert.ok(!normal.body.data.some((c) => c.id === created.body.data.id));
    assert.ok(all.body.data.some((c) => c.id === created.body.data.id));
  });

  it('las categorías del sistema se pueden renombrar y desactivar (no borrar)', async () => {
    const tools = (await api('get', '/categories?type=expense', 'finance')).body.data.find((c) => c.name === 'Herramientas');
    const res = await api('patch', `/categories/${tools.id}`).send({ isActive: false });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.isSystem, true);
    assert.equal((await api('delete', `/categories/${tools.id}`)).status, 404);
  });

  it('no permite editar categorías de otra empresa', async () => {
    const other = await Company.create({ name: 'Otra', slug: `otra-${randomUUID().slice(0, 8)}` });
    const foreign = await Category.create({ companyId: other.id, type: 'income', name: 'Ajena' });

    assert.equal((await api('patch', `/categories/${foreign.id}`).send({ name: 'Mía' })).status, 404);

    // Tampoco usarla como padre.
    const asParent = await api('post', '/categories').send({ parentId: foreign.id, name: 'Intrusa' });
    assert.equal(asParent.status, 404);

    await foreign.destroy();
    await other.destroy();
  });
});

/* ------------------------------------------------------------------ */

describe('Tarea 5.3 — métodos de pago', () => {
  it('existen los métodos aprobados, en su orden', async () => {
    const res = await api('get', '/payment-methods', 'finance');

    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.map((m) => m.name), DEFAULT_PAYMENT_METHODS.map((m) => m.name));
    assert.equal(res.body.data.find((m) => m.name === 'Nequi').type, 'digital_wallet');
  });

  it('crea uno nuevo al final y audita', async () => {
    const name = unique('Bre-B');
    const res = await api('post', '/payment-methods').send({ name, type: 'bank_transfer' });

    assert.equal(res.status, 201);
    assert.equal(res.body.data.isSystem, false);
    assert.ok(res.body.data.sortOrder > 60);
    assert.ok(await AuditLog.findOne({ where: { action: 'payment_method.created', entityId: res.body.data.id } }));
  });

  it('no repite nombres (sin distinguir mayúsculas)', async () => {
    const res = await api('post', '/payment-methods').send({ name: 'nequi', type: 'digital_wallet' });
    assert.equal(res.status, 409);
  });

  it('valida el tipo', async () => {
    const res = await api('post', '/payment-methods').send({ name: 'Cripto', type: 'crypto' });
    assert.equal(res.status, 422);
  });

  it('desactiva (no borra) y audita el cambio', async () => {
    const daviplata = (await api('get', '/payment-methods', 'finance')).body.data.find((m) => m.name === 'Daviplata');
    const res = await api('patch', `/payment-methods/${daviplata.id}`).send({ isActive: false });

    assert.equal(res.status, 200);
    const visible = await api('get', '/payment-methods', 'finance');
    assert.ok(!visible.body.data.some((m) => m.id === daviplata.id));
    const all = await api('get', '/payment-methods?includeInactive=true', 'finance');
    assert.ok(all.body.data.some((m) => m.id === daviplata.id));

    const log = await AuditLog.findOne({ where: { action: 'payment_method.updated', entityId: daviplata.id } });
    assert.deepEqual(log.oldValues, { isActive: true });
  });

  it('modificar exige settings.manage', async () => {
    const res = await api('post', '/payment-methods', 'finance').send({ name: 'Prohibido', type: 'cash' });
    assert.equal(res.status, 403);
  });
});
