'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const {
  sequelize, Company, CompanyCurrency, Vendor, Project, Server, ServerProject, AuditLog, Role, Permission, RolePermission, UserRole,
} = require('../src/api/models');
const allocationService = require('../src/services/server-allocation.service');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const trackedUsers = [];
const customRoleIds = [];
const tokens = {};
const otherCompanies = [];
let nexoon;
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
  originalCurrencies = await CompanyCurrency.findAll({ where: { companyId: nexoon.id }, raw: true });
  await CompanyCurrency.upsert({ companyId: nexoon.id, currencyCode: 'USD', isActive: true });
  await loginAs('admin', 'admin'); // manage + financial
  await loginAs('finance', 'finance'); // read + financial
  await loginAs('project_manager', 'pm'); // solo read
  await loginAs(await customRole('ops', ['infrastructure.read', 'infrastructure.manage']), 'ops'); // gestiona sin ver precios
});

after(async () => {
  const companyIds = [nexoon.id, ...otherCompanies.map((c) => c.id)];
  await ServerProject.destroy({ where: { companyId: companyIds } });
  await Server.destroy({ where: { companyId: companyIds } });
  await Project.destroy({ where: { companyId: companyIds } });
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

const api = (method, path, who = 'admin') =>
  request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);

const newProject = (extra = {}) =>
  Project.create({ companyId: nexoon.id, code: `T-${randomUUID().slice(0, 6)}`, name: 'Proyecto', category: 'other', currencyCode: 'COP', ...extra });

async function newServer(extra = {}) {
  const res = await api('post', '/servers').send({ name: `VPS ${randomUUID().slice(0, 6)}`, kind: 'vps', ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}

describe('Servidores', () => {
  it('registra un servidor completo; el precio solo lo ve quien tiene infrastructure.financial', async () => {
    const vendor = await Vendor.create({ companyId: nexoon.id, name: `Hostinger ${randomUUID().slice(0, 4)}` });
    const server = await newServer({
      vendorId: vendor.id, ipAddress: '203.0.113.10', hostname: 'VPS1.Nexoon.co', operatingSystem: 'Ubuntu 24.04', region: 'São Paulo',
      planName: 'KVM 4', cpuCores: 4, ramGb: 16, storageGb: '200', bandwidthTb: '16', contractPrice: 45.99, currencyCode: 'usd',
      billingCycle: 'monthly', contractedOn: '2026-01-10', renewsOn: '2027-01-10', autoRenew: true, credentialsLocation: 'Gestor de contraseñas → VPS-1',
    });
    assert.equal(server.hostname, 'vps1.nexoon.co');
    assert.equal(server.ramGb, '16.00');
    assert.equal(server.contractPrice, '45.99');
    assert.equal(server.currencyCode, 'USD');
    assert.equal(server.vendor.id, vendor.id);
    assert.equal(server.allocation.unallocatedPct, '100.00');

    assert.equal((await api('get', `/servers/${server.id}`, 'finance')).body.data.contractPrice, '45.99');
    const pmView = (await api('get', `/servers/${server.id}`, 'pm')).body.data;
    assert.equal(pmView.contractPrice, undefined);
    assert.equal(pmView.currencyCode, undefined);
    assert.equal(pmView.hostname, 'vps1.nexoon.co');

    assert.ok(await AuditLog.findOne({ where: { entityId: server.id, action: 'server.created' } }));
  });

  it('permisos: leer, gestionar y precios por separado', async () => {
    assert.equal((await api('post', '/servers', 'pm').send({ name: 'No', kind: 'vps' })).status, 403);
    assert.equal((await api('post', '/servers', 'finance').send({ name: 'No', kind: 'vps' })).status, 403);
    assert.equal((await api('post', '/servers', 'ops').send({ name: `Ops ${randomUUID().slice(0, 4)}`, kind: 'vps', contractPrice: '10', currencyCode: 'COP', billingCycle: 'monthly' })).status, 403);
    const created = await api('post', '/servers', 'ops').send({ name: `Ops ${randomUUID().slice(0, 4)}`, kind: 'cloud' });
    assert.equal(created.status, 201);
    assert.equal(created.body.data.contractPrice, undefined);
  });

  it('valida datos, rechaza credenciales y nombres repetidos', async () => {
    const err = async (body, field, status = 422) => {
      const res = await api('post', '/servers').send({ name: `X ${randomUUID().slice(0, 6)}`, kind: 'vps', ...body });
      assert.equal(res.status, status, `${field}: ${JSON.stringify(res.body)}`);
      assert.ok(res.body.error.details.some((d) => d.field === field), JSON.stringify(res.body.error.details));
    };
    await err({ contractPrice: '10' }, 'currencyCode');
    await err({ ipAddress: '999.1.1.1' }, 'ipAddress');
    await err({ hostname: 'no válido' }, 'hostname');
    await err({ contractedOn: '2026-05-01', renewsOn: '2026-04-01' }, 'renewsOn');
    await err({ password: 'secreto' }, 'password');
    await err({ sshKey: 'ssh-rsa AAA' }, 'sshKey');
    await err({ contractPrice: '10', currencyCode: 'JPY', billingCycle: 'monthly' }, 'currencyCode');
    const archived = await Vendor.create({ companyId: nexoon.id, name: `Viejo ${randomUUID().slice(0, 4)}`, archivedAt: new Date() });
    await err({ vendorId: archived.id }, 'vendorId');
    await err({ kind: 'nube' }, 'kind');

    const server = await newServer();
    const dup = await api('post', '/servers').send({ name: server.name, kind: 'vps' });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error.details[0].field, 'name');
  });
});

describe('Prorrateo entre proyectos', () => {
  it('reparto con vigencia: lo no asignado es costo general y el pasado no cambia', async () => {
    const server = await newServer();
    const a = await newProject({ name: 'Rutas' });
    const b = await newProject({ name: 'Citas' });

    let periods = (await api('put', `/servers/${server.id}/allocations`).send({
      effectiveFrom: '2026-01-01', allocations: [{ projectId: a.id, allocationPct: '50' }, { projectId: b.id, allocationPct: 30 }],
    })).body.data;
    assert.equal(periods.length, 1);
    assert.equal(periods[0].allocatedPct, '80.00');
    assert.equal(periods[0].unallocatedPct, '20.00');
    assert.equal(periods[0].validTo, null);

    const shown = (await api('get', `/servers/${server.id}`, 'pm')).body.data.allocation;
    assert.deepEqual(shown.projects.map((p) => [p.projectId, p.allocationPct]), [[a.id, '50.00'], [b.id, '30.00']]);
    assert.equal(shown.unallocatedPct, '20.00');
    assert.equal((await api('get', `/servers?projectId=${b.id}`, 'pm')).body.meta.total, 1);

    // Nuevo reparto desde junio: el anterior se cierra el 31 de mayo.
    periods = (await api('put', `/servers/${server.id}/allocations`).send({ effectiveFrom: '2026-06-01', allocations: [{ projectId: a.id, allocationPct: '100' }] })).body.data;
    assert.equal(periods.length, 2);
    assert.equal(periods[1].validTo, '2026-05-31');
    // Abril conserva el reparto de enero (el pasado no cambia).
    const april = await allocationService.allocationAt(nexoon.id, server.id, '2026-04-15');
    assert.deepEqual(april.map((r) => r.allocationPct).sort(), ['30.00', '50.00']);
    const july = await allocationService.allocationAt(nexoon.id, server.id, '2026-07-15');
    assert.deepEqual(july, [{ projectId: a.id, allocationPct: '100.00' }]);

    // No se reescribe el pasado; el mismo día corrige.
    const past = await api('put', `/servers/${server.id}/allocations`).send({ effectiveFrom: '2026-03-01', allocations: [] });
    assert.equal(past.status, 409);
    periods = (await api('put', `/servers/${server.id}/allocations`).send({ effectiveFrom: '2026-06-01', allocations: [{ projectId: a.id, allocationPct: '60' }] })).body.data;
    assert.equal(periods.length, 2);
    assert.equal(periods[0].allocatedPct, '60.00');

    // Reparto vacío: todo el servidor queda como costo general.
    periods = (await api('put', `/servers/${server.id}/allocations`).send({ effectiveFrom: '2026-09-01', allocations: [] })).body.data;
    assert.equal(periods[0].validTo, '2026-08-31');
    assert.deepEqual(await allocationService.allocationAt(nexoon.id, server.id, '2026-09-15'), []);
    assert.ok(await AuditLog.findOne({ where: { entityId: server.id, action: 'server.allocation_changed' } }));
  });

  it('valida el reparto: máximo 100 %, sin repetir, proyectos vigentes y permisos', async () => {
    const server = await newServer();
    const a = await newProject();
    const b = await newProject();
    const archived = await newProject({ archivedAt: new Date() });
    const put = (allocations, who = 'admin') => api('put', `/servers/${server.id}/allocations`, who).send({ effectiveFrom: '2026-02-01', allocations });

    let res = await put([{ projectId: a.id, allocationPct: '70' }, { projectId: b.id, allocationPct: '40' }]);
    assert.equal(res.status, 422);
    assert.equal(res.body.error.details[0].field, 'allocations');
    res = await put([{ projectId: a.id, allocationPct: '10' }, { projectId: a.id, allocationPct: '10' }]);
    assert.equal(res.body.error.details[0].field, 'allocations[1].projectId');
    res = await put([{ projectId: archived.id, allocationPct: '10' }]);
    assert.equal(res.body.error.details[0].field, 'allocations[0].projectId');
    res = await put([{ projectId: a.id, allocationPct: '0' }]);
    assert.equal(res.status, 422);
    res = await put([{ projectId: a.id, allocationPct: '33.333' }]);
    assert.equal(res.status, 422);
    assert.equal((await put([{ projectId: a.id, allocationPct: '10' }], 'pm')).status, 403);
    assert.equal((await put([{ projectId: a.id, allocationPct: '33.33' }, { projectId: b.id, allocationPct: '66.67' }])).status, 200);
  });

  it('cancelar cierra el reparto; un servidor cancelado no se reparte; reactivar no lo reabre', async () => {
    const server = await newServer();
    const a = await newProject();
    await api('put', `/servers/${server.id}/allocations`).send({ effectiveFrom: '2026-01-01', allocations: [{ projectId: a.id, allocationPct: '100' }] });

    const cancelled = await api('patch', `/servers/${server.id}`).send({ status: 'cancelled', cancelledOn: '2026-10-31' });
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
    assert.equal(cancelled.body.data.cancelledOn, '2026-10-31');
    const periods = (await api('get', `/servers/${server.id}/allocations`)).body.data;
    assert.equal(periods[0].validTo, '2026-10-31');
    assert.equal((await api('put', `/servers/${server.id}/allocations`).send({ effectiveFrom: '2026-11-01', allocations: [] })).status, 409);
    assert.equal((await api('get', '/servers')).body.data.some((s) => s.id === server.id), false);
    assert.equal((await api('get', '/servers?includeCancelled=true')).body.data.some((s) => s.id === server.id), true);
    assert.ok(await AuditLog.findOne({ where: { entityId: server.id, action: 'server.cancelled' } }));

    const reactivated = await api('patch', `/servers/${server.id}`).send({ status: 'active' });
    assert.equal(reactivated.body.data.cancelledOn, null);
    assert.equal(reactivated.body.data.allocation.unallocatedPct, '100.00');
  });

  it('no expone ni reparte servidores o proyectos de otra empresa', async () => {
    const company = await Company.create({ name: 'Ajena', slug: `ajena-${randomUUID().slice(0, 8)}` });
    otherCompanies.push(company);
    const foreign = await Server.create({ companyId: company.id, name: 'Ajeno', kind: 'vps' });
    const foreignProject = await Project.create({ companyId: company.id, code: 'X-1', name: 'Ajeno', category: 'other', currencyCode: 'COP' });
    assert.equal((await api('get', `/servers/${foreign.id}`)).status, 404);
    assert.equal((await api('patch', `/servers/${foreign.id}`).send({ notes: 'x' })).status, 404);
    const mine = await newServer();
    const res = await api('put', `/servers/${mine.id}/allocations`).send({ effectiveFrom: '2026-01-01', allocations: [{ projectId: foreignProject.id, allocationPct: '10' }] });
    assert.equal(res.status, 422);
  });
});
