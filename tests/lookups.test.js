'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const { sequelize, Company, CompanyCurrency, User, Client, Employee, Opportunity } = require('../src/api/models');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const trackedUsers = [];
const tokens = {};
const users = {};
let nexoon;
let other;
let originalCurrencies = [];
const created = [];

async function loginAs(roleSlug, key, extra = {}) {
  const entry = await createTestUser({ role: roleSlug, ...extra });
  trackedUsers.push(entry);
  users[key] = entry.user;
  if (extra.status === 'inactive') return;
  const res = await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password });
  tokens[key] = res.body.data.accessToken;
}

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  originalCurrencies = await CompanyCurrency.findAll({ where: { companyId: nexoon.id }, raw: true });
  await loginAs('sales', 'sales'); // clients.read, sin settings.read ni users.read
  await loginAs('developer', 'developer'); // sin clients.read
  await loginAs('project_manager', 'pm'); // projects.create/update, sin settings.read
  await loginAs('sales', 'inactive', { status: 'inactive' });
  other = await Company.create({ name: 'Otra', slug: `otra-${randomUUID().slice(0, 8)}` });
  users.foreign = await User.create({
    companyId: other.id, fullName: 'Usuario ajeno', username: `ajeno.${randomUUID().slice(0, 6)}`, passwordHash: 'x'.repeat(60),
  });
});

after(async () => {
  for (const { client, archived, active, retired, won, open } of created) {
    await Opportunity.destroy({ where: { id: [won.id, open.id] } });
    await Client.destroy({ where: { id: [client.id, archived.id] } });
    await Employee.destroy({ where: { id: [active.id, retired.id] } });
  }
  await CompanyCurrency.destroy({ where: { companyId: nexoon.id } });
  await CompanyCurrency.bulkCreate(originalCurrencies);
  await removeTestUsers(trackedUsers);
  await User.destroy({ where: { companyId: other.id }, force: true });
  await Company.destroy({ where: { id: other.id } });
  await sequelize.close();
});

const api = (path, who) => request(app).get(`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);

describe('Tarea 10.3 — GET /lookups/crm', () => {
  it('el comercial obtiene monedas activas (base primero) sin tener settings.read', async () => {
    await CompanyCurrency.upsert({ companyId: nexoon.id, currencyCode: 'USD', isActive: true });
    await CompanyCurrency.upsert({ companyId: nexoon.id, currencyCode: 'EUR', isActive: false });

    const res = await api('/lookups/crm', 'sales');
    assert.equal(res.status, 200);
    assert.equal(res.body.data.baseCurrency, 'COP');
    const codes = res.body.data.currencies.map((c) => c.code);
    assert.equal(codes[0], 'COP');
    assert.ok(codes.includes('USD'));
    assert.ok(!codes.includes('EUR'), 'las monedas inactivas no aparecen');
    assert.equal((await api('/currencies', 'sales')).status, 403, 'sigue sin acceso a la configuración');
  });

  it('solo usuarios activos de la empresa, con id y nombre (sin correo ni roles)', async () => {
    const res = await api('/lookups/crm', 'sales');
    const list = res.body.data.users;
    const ids = list.map((u) => u.id);

    assert.ok(ids.includes(users.sales.id));
    assert.ok(!ids.includes(users.inactive.id), 'sin inactivos');
    assert.ok(!ids.includes(users.foreign.id), 'sin usuarios de otra empresa');
    assert.deepEqual(Object.keys(list[0]).sort(), ['fullName', 'id']);
    assert.equal((await api('/users', 'sales')).status, 403, 'sigue sin acceso a la gestión de usuarios');
  });

  it('GET /lookups/projects: el Project Manager obtiene colaboradores, clientes, oportunidades ganadas y monedas', async () => {
    const client = await Client.create({ companyId: nexoon.id, type: 'company', name: `Lookup ${randomUUID().slice(0, 6)}` });
    const archived = await Client.create({ companyId: nexoon.id, type: 'company', name: 'Archivado lookup', archivedAt: new Date() });
    const active = await Employee.create({ companyId: nexoon.id, fullName: 'Activa Lookup', position: 'Dev', employmentType: 'employee', hireDate: '2026-01-01', hourlyCost: '90000' });
    const retired = await Employee.create({ companyId: nexoon.id, fullName: 'Retirado Lookup', position: 'Dev', employmentType: 'employee', hireDate: '2026-01-01', status: 'inactive', endDate: '2026-02-01' });
    const won = await Opportunity.create({ companyId: nexoon.id, clientId: client.id, title: 'Ganada lookup', stage: 'won', estimatedAmount: '1', currencyCode: 'COP', probability: 100, closedAt: '2026-11-01' });
    const open = await Opportunity.create({ companyId: nexoon.id, clientId: client.id, title: 'Abierta lookup', currencyCode: 'COP', probability: 10 });
    created.push({ client, archived, active, retired, won, open });

    const res = await api('/lookups/projects', 'pm');
    assert.equal(res.status, 200);
    const { employees, clients, wonOpportunities, currencies } = res.body.data;
    assert.ok(employees.some((e) => e.id === active.id));
    assert.ok(!employees.some((e) => e.id === retired.id), 'sin colaboradores retirados');
    assert.deepEqual(Object.keys(employees[0]).sort(), ['fullName', 'id', 'position'], 'nunca el costo por hora');
    assert.ok(clients.some((c) => c.id === client.id));
    assert.ok(!clients.some((c) => c.id === archived.id), 'sin clientes archivados');
    assert.ok(wonOpportunities.some((o) => o.id === won.id && o.clientId === client.id));
    assert.ok(!wonOpportunities.some((o) => o.id === open.id), 'solo ganadas');
    assert.ok(currencies.length >= 1);
    assert.equal((await api('/currencies', 'pm')).status, 403, 'sigue sin acceso a la configuración');
  });

  it('GET /lookups/projects exige poder crear o editar proyectos', async () => {
    assert.equal((await api('/lookups/projects', 'developer')).status, 403);
    assert.equal((await api('/lookups/projects', 'sales')).status, 403);
  });

  it('exige clients.read', async () => {
    assert.equal((await api('/lookups/crm', 'developer')).status, 403);
    assert.equal((await request(app).get('/api/v1/lookups/crm')).status, 401);
  });
});
