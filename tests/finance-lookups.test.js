'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const { sequelize, Company, Client, Vendor, FinancialAccount, Project, Server, Domain } = require('../src/api/models');
const { createTestUser, removeTestUsers } = require('./helpers/users');
const { sellProject, removeSales } = require('./helpers/sales');

const trackedUsers = [];
const tokens = {};
let nexoon;
let other;
const rows = {};

async function loginAs(roleSlug, key) {
  const entry = await createTestUser({ role: roleSlug });
  trackedUsers.push(entry);
  const res = await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password });
  tokens[key] = res.body.data.accessToken;
}

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  other = await Company.create({ name: 'Otra', slug: `otra-${randomUUID().slice(0, 8)}` });
  await loginAs('finance', 'finance');
  await loginAs('developer', 'developer');
  await loginAs('project_manager', 'pm');
  await loginAs('sales', 'sales');
  rows.client = await Client.create({ companyId: nexoon.id, type: 'company', name: 'Cliente lookup', status: 'client', archivedAt: new Date() });
  rows.vendor = await Vendor.create({ companyId: nexoon.id, name: 'Proveedor lookup' });
  rows.active = await FinancialAccount.create({ companyId: nexoon.id, name: `Activa ${randomUUID().slice(0, 4)}`, type: 'bank', currencyCode: 'COP', openingDate: '2026-01-01' });
  rows.inactive = await FinancialAccount.create({ companyId: nexoon.id, name: `Inactiva ${randomUUID().slice(0, 4)}`, type: 'cash', currencyCode: 'COP', openingDate: '2026-01-01', isActive: false });
  rows.foreignVendor = await Vendor.create({ companyId: other.id, name: 'Proveedor ajeno' });
  rows.project = await Project.create({ companyId: nexoon.id, code: `L-${randomUUID().slice(0, 6)}`, name: 'Proyecto lookup', category: 'other', currencyCode: 'COP' });
  await sellProject(rows.project, rows.client.id);
  rows.server = await Server.create({
    companyId: nexoon.id, name: `VPS lookup ${randomUUID().slice(0, 4)}`, kind: 'vps', ipAddress: '10.0.0.9', contractPrice: '50000', currencyCode: 'COP', billingCycle: 'monthly',
  });
  rows.foreignServer = await Server.create({ companyId: other.id, name: 'VPS ajeno', kind: 'vps' });
  rows.domain = await Domain.create({ companyId: nexoon.id, name: `lookup-${randomUUID().slice(0, 6)}.co`, status: 'cancelled', endedOn: '2026-01-01' });
});

after(async () => {
  await Domain.destroy({ where: { id: rows.domain.id } });
  await Server.destroy({ where: { id: [rows.server.id, rows.foreignServer.id] } });
  await removeSales({ projectId: rows.project.id });
  await Project.destroy({ where: { id: rows.project.id } });
  await FinancialAccount.destroy({ where: { id: [rows.active.id, rows.inactive.id] } });
  await Vendor.destroy({ where: { id: [rows.vendor.id, rows.foreignVendor.id] } });
  await Client.destroy({ where: { id: rows.client.id } });
  await removeTestUsers(trackedUsers);
  await Company.destroy({ where: { id: other.id } });
  await sequelize.close();
});

const api = (path, who) => request(app).get(`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);

describe('Tarea 14.1 — GET /lookups/finance', () => {
  it('devuelve lo necesario para los formularios de Finanzas', async () => {
    const res = await api('/lookups/finance', 'finance');
    assert.equal(res.status, 200);
    const data = res.body.data;
    assert.equal(data.baseCurrency, 'COP');
    assert.ok(data.currencies.some((c) => c.code === 'COP'));
    assert.equal(typeof data.defaultPaymentTermsDays, 'number');
    assert.ok(data.incomeCategories.length > 0 && data.expenseCategories.length > 0);
    assert.ok(data.paymentMethods.length > 0);

    // El cliente archivado aparece marcado (puede tener saldos pendientes).
    const client = data.clients.find((c) => c.id === rows.client.id);
    assert.deepEqual(Object.keys(client).sort(), ['id', 'isArchived', 'name', 'tradeName']);
    assert.equal(client.isArchived, true);
    assert.ok(data.vendors.some((v) => v.id === rows.vendor.id));
    assert.ok(!data.vendors.some((v) => v.id === rows.foreignVendor.id));

    // Solo cuentas activas.
    assert.ok(data.accounts.some((a) => a.id === rows.active.id));
    assert.ok(!data.accounts.some((a) => a.id === rows.inactive.id));

    // Servidores para imputarles cuentas por pagar (16.1): solo id, nombre y estado.
    const server = data.servers.find((x) => x.id === rows.server.id);
    assert.deepEqual(server, { id: rows.server.id, name: rows.server.name, status: 'active', cancelledOn: null });
    assert.ok(!data.servers.some((x) => x.id === rows.foreignServer.id));
  });

  it('exige finance.read', async () => {
    assert.equal((await api('/lookups/finance', 'developer')).status, 403);
  });
});

describe('Tarea 16.1 — GET /lookups/infrastructure', () => {
  it('devuelve proveedores, clientes, proyectos, servidores, dominios y monedas sin datos sensibles', async () => {
    const res = await api('/lookups/infrastructure', 'pm');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const data = res.body.data;
    assert.equal(data.baseCurrency, 'COP');
    assert.ok(data.currencies.some((c) => c.code === 'COP'));
    assert.ok(data.vendors.some((v) => v.id === rows.vendor.id));
    assert.ok(!data.vendors.some((v) => v.id === rows.foreignVendor.id));
    assert.equal(data.clients.find((c) => c.id === rows.client.id).isArchived, true);
    assert.deepEqual(data.projects.find((p) => p.id === rows.project.id), {
      id: rows.project.id, code: rows.project.code, name: 'Proyecto lookup', clientIds: [rows.client.id], isArchived: false,
    });
    // Sin IP ni precio, aunque el servidor los tenga.
    assert.deepEqual(Object.keys(data.servers.find((x) => x.id === rows.server.id)).sort(), ['cancelledOn', 'id', 'name', 'status']);
    assert.ok(!data.servers.some((x) => x.id === rows.foreignServer.id));
    assert.deepEqual(data.domains.find((d) => d.id === rows.domain.id), { id: rows.domain.id, name: rows.domain.name, status: 'cancelled' });
  });

  it('exige infrastructure.read', async () => {
    assert.equal((await api('/lookups/infrastructure', 'sales')).status, 403);
  });
});
