'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const {
  sequelize, Company, CompanyCurrency, Client, Vendor, Project, Server, Domain, InfrastructureService, AuditLog, Role, Permission,
  RolePermission, UserRole,
} = require('../src/api/models');
const { addDays } = require('../src/utils/dates');
const { today } = require('../src/services/finance-document.helpers');
const { createTestUser, removeTestUsers } = require('./helpers/users');
const { sellProject, removeSales } = require('./helpers/sales');

const trackedUsers = [];
const customRoleIds = [];
const tokens = {};
const otherCompanies = [];
let nexoon;
let day;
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
  day = await today(nexoon.id);
  originalCurrencies = await CompanyCurrency.findAll({ where: { companyId: nexoon.id }, raw: true });
  await CompanyCurrency.upsert({ companyId: nexoon.id, currencyCode: 'USD', isActive: true });
  await loginAs('admin', 'admin'); // manage + financial
  await loginAs('project_manager', 'pm'); // solo read
  await loginAs(await customRole('ops', ['infrastructure.read', 'infrastructure.manage']), 'ops'); // gestiona sin ver precios
  await loginAs('sales', 'sales'); // sin infraestructura
});

after(async () => {
  const companyIds = [nexoon.id, ...otherCompanies.map((c) => c.id)];
  await InfrastructureService.destroy({ where: { companyId: companyIds } });
  await Domain.destroy({ where: { companyId: companyIds } });
  await Server.destroy({ where: { companyId: companyIds } });
  await removeSales({ companyId: companyIds });
  await Project.destroy({ where: { companyId: companyIds } });
  await Client.destroy({ where: { companyId: companyIds }, force: true });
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

const unique = () => randomUUID().slice(0, 8);
const newClient = (extra = {}) => Client.create({ companyId: nexoon.id, type: 'company', name: `Cliente ${unique()}`, status: 'client', ...extra });
/** Fase 32: `clientId` = el cliente que compró el proyecto (se registra la venta). */
async function newProject({ clientId, ...extra } = {}) {
  const project = await Project.create({ companyId: nexoon.id, code: `T-${unique()}`, name: 'Proyecto', category: 'other', currencyCode: 'COP', ...extra });
  if (clientId) await sellProject(project, clientId);
  return project;
}

async function newDomain(extra = {}, who = 'admin') {
  const res = await api('post', '/domains', who).send({ name: `d${unique()}.co`, ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}

describe('Dominios', () => {
  it('registra un dominio completo; el cliente sale del proyecto y el precio solo lo ve quien tiene infrastructure.financial', async () => {
    const vendor = await Vendor.create({ companyId: nexoon.id, name: `Registrador ${unique()}` });
    const client = await newClient();
    const project = await newProject({ clientId: client.id });
    const server = await Server.create({ companyId: nexoon.id, name: `VPS ${unique()}`, kind: 'vps' });
    const name = `Cliente-${unique()}.COM.CO`;

    const res = await api('post', '/domains').send({
      name: `  ${name} `,
      registrarVendorId: vendor.id,
      projectId: project.id,
      serverId: server.id,
      dnsProvider: 'Cloudflare',
      registeredOn: '2025-01-10',
      expiresOn: '2027-01-10',
      autoRenew: true,
      contractPrice: 89000,
      currencyCode: 'cop',
      billingCycle: 'annual',
      credentialsLocation: 'Bitwarden › Dominios',
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const domain = res.body.data;
    assert.equal(domain.name, name.toLowerCase());
    assert.deepEqual(domain.client, { id: client.id, name: client.name });
    assert.equal(domain.project.id, project.id);
    assert.equal(domain.server.id, server.id);
    assert.equal(domain.registrar.id, vendor.id);
    assert.equal(domain.contractPrice, '89000.00');
    assert.equal(domain.currencyCode, 'COP');
    assert.equal(domain.isExpired, false);

    const asPm = await api('get', `/domains/${domain.id}`, 'pm');
    assert.equal(asPm.status, 200);
    assert.equal(asPm.body.data.contractPrice, undefined);
    assert.equal(asPm.body.data.billingCycle, undefined);
    assert.equal((await api('get', '/domains', 'sales')).status, 403);

    // Nombre repetido (sin importar mayúsculas) → 409; un cliente que no compró el proyecto → 422.
    assert.equal((await api('post', '/domains').send({ name: name.toUpperCase() })).status, 409);
    const other = await newClient();
    const mismatch = await api('post', '/domains').send({ name: `x${unique()}.co`, projectId: project.id, clientId: other.id });
    assert.equal(mismatch.status, 422);
    assert.equal(mismatch.body.error.details[0].field, 'clientId');

    const audit = await AuditLog.findOne({ where: { entityType: 'domain', entityId: domain.id, action: 'domain.created' } });
    assert.ok(audit);
  });

  it('valida nombre, precio completo, fechas, credenciales y permisos', async () => {
    for (const name of ['nexoon', 'https://nexoon.co', 'nexoon.co/app', '-bad.co', 'a b.co']) {
      assert.equal((await api('post', '/domains').send({ name })).status, 422, name);
    }
    const partial = await api('post', '/domains').send({ name: `p${unique()}.co`, contractPrice: 10000 });
    assert.equal(partial.status, 422);
    assert.equal(partial.body.error.details[0].field, 'currencyCode');
    const dates = await api('post', '/domains').send({ name: `f${unique()}.co`, registeredOn: '2026-05-01', expiresOn: '2026-04-01' });
    assert.equal(dates.status, 422);
    assert.equal((await api('post', '/domains').send({ name: `s${unique()}.co`, password: 'x' })).status, 422);

    // Sin infrastructure.financial: gestiona, pero enviar precio → 403. Solo lectura → 403 al crear.
    await newDomain({}, 'ops');
    const withPrice = await api('post', '/domains', 'ops').send({ name: `o${unique()}.co`, contractPrice: 1, currencyCode: 'COP', billingCycle: 'annual' });
    assert.equal(withPrice.status, 403);
    assert.equal((await api('post', '/domains', 'pm').send({ name: `r${unique()}.co` })).status, 403);

    const archived = await newProject({ archivedAt: new Date() });
    assert.equal((await api('post', '/domains').send({ name: `a${unique()}.co`, projectId: archived.id })).status, 422);
    const cancelled = await Server.create({ companyId: nexoon.id, name: `Off ${unique()}`, kind: 'vps', status: 'cancelled', cancelledOn: day });
    assert.equal((await api('post', '/domains').send({ name: `c${unique()}.co`, serverId: cancelled.id })).status, 422);
  });

  it('calcula "vencido", transfiere con fecha de fin y reactiva limpiándola', async () => {
    const expired = await newDomain({ expiresOn: addDays(day, -3) });
    assert.equal(expired.isExpired, true);
    const listed = await api('get', '/domains?expired=true&limit=100');
    assert.ok(listed.body.data.some((d) => d.id === expired.id));

    const transferred = await api('patch', `/domains/${expired.id}`).send({ status: 'transferred' });
    assert.equal(transferred.status, 200, JSON.stringify(transferred.body));
    assert.equal(transferred.body.data.endedOn, day);
    assert.equal(transferred.body.data.isExpired, false);
    const active = await api('get', '/domains?limit=100');
    assert.ok(!active.body.data.some((d) => d.id === expired.id), 'los terminados no salen por defecto');
    const all = await api('get', '/domains?includeEnded=true&limit=100');
    assert.ok(all.body.data.some((d) => d.id === expired.id));

    const back = await api('patch', `/domains/${expired.id}`).send({ status: 'active', expiresOn: addDays(day, 365) });
    assert.equal(back.status, 200);
    assert.equal(back.body.data.endedOn, null);
    const actions = (await AuditLog.findAll({ where: { entityType: 'domain', entityId: expired.id }, order: [['seq', 'ASC']] })).map((a) => a.action);
    assert.deepEqual(actions, ['domain.created', 'domain.transferred', 'domain.reactivated']);

    // Otra empresa: 404.
    const company = await Company.create({ name: 'Ajena', slug: `ajena-${unique()}` });
    otherCompanies.push(company);
    const foreign = await Domain.create({ companyId: company.id, name: 'ajeno.co' });
    assert.equal((await api('get', `/domains/${foreign.id}`)).status, 404);
    assert.equal((await api('patch', `/domains/${foreign.id}`).send({ notes: 'x' })).status, 404);
  });
});

describe('Servicios de infraestructura', () => {
  it('registra, filtra por tipo, valida relaciones y cancela con fecha', async () => {
    const domain = await newDomain();
    const project = await newProject();
    const res = await api('post', '/infrastructure-services').send({
      name: 'Certificado SSL',
      type: 'ssl_certificate',
      domainId: domain.id,
      projectId: project.id,
      startedOn: '2026-01-01',
      renewsOn: '2027-01-01',
      contractPrice: '12.5',
      currencyCode: 'USD',
      billingCycle: 'annual',
      credentialsLocation: 'Bitwarden › SSL',
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const service = res.body.data;
    assert.equal(service.domain.id, domain.id);
    assert.equal(service.contractPrice, '12.50');

    const byType = await api('get', '/infrastructure-services?type=ssl_certificate&limit=100');
    assert.ok(byType.body.data.some((s) => s.id === service.id));
    assert.equal(byType.body.data.every((s) => s.type === 'ssl_certificate'), true);
    assert.equal((await api('get', `/infrastructure-services/${service.id}`, 'pm')).body.data.contractPrice, undefined);

    assert.equal((await api('post', '/infrastructure-services').send({ name: 'X', type: 'ssl_certificate' })).status, 422);
    assert.equal((await api('post', '/infrastructure-services').send({ name: 'Sin tipo' })).status, 422);
    assert.equal((await api('post', '/infrastructure-services').send({ name: 'Llave', type: 'api', apiKey: 'sk-123' })).status, 422);
    const ended = await newDomain({ status: 'cancelled' });
    assert.equal(ended.endedOn, day);
    assert.equal((await api('post', '/infrastructure-services').send({ name: 'Correo', type: 'email', domainId: ended.id })).status, 422);
    const dates = await api('post', '/infrastructure-services').send({ name: 'Backup', type: 'backup', startedOn: '2026-05-01', renewsOn: '2026-04-30' });
    assert.equal(dates.status, 422);

    const cancelled = await api('patch', `/infrastructure-services/${service.id}`).send({ status: 'cancelled', cancelledOn: '2026-10-01' });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.data.cancelledOn, '2026-10-01');
    const listed = await api('get', '/infrastructure-services?limit=100');
    assert.ok(!listed.body.data.some((s) => s.id === service.id));
    const audit = await AuditLog.findOne({ where: { entityType: 'infrastructure_service', entityId: service.id, action: 'infrastructure_service.cancelled' } });
    assert.ok(audit);
  });
});

describe('Renovaciones próximas', () => {
  it('reúne servidores, dominios y servicios por fecha, incluye lo vencido y respeta el permiso de precios', async () => {
    const tag = unique();
    const server = await api('post', '/servers').send({
      name: `R-VPS ${tag}`, kind: 'vps', renewsOn: addDays(day, 10), contractPrice: 20, currencyCode: 'USD', billingCycle: 'monthly',
    });
    assert.equal(server.status, 201, JSON.stringify(server.body));
    const domain = await newDomain({ name: `r-${tag}.co`, expiresOn: addDays(day, -2) });
    const svc = await api('post', '/infrastructure-services').send({ name: `R-DB ${tag}`, type: 'database', renewsOn: addDays(day, 30) });
    const far = await api('post', '/infrastructure-services').send({ name: `R-Lejos ${tag}`, type: 'saas', renewsOn: addDays(day, 200) });
    const gone = await newDomain({ name: `r-gone-${tag}.co`, expiresOn: addDays(day, 5), status: 'cancelled' });

    const res = await api('get', '/infrastructure/renewals?days=60');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const { items, from, until, overdue } = res.body.data;
    assert.equal(from, day);
    assert.equal(until, addDays(day, 60));
    const mine = items.filter((i) => [server.body.data.id, domain.id, svc.body.data.id, far.body.data.id, gone.id].includes(i.id));
    assert.deepEqual(mine.map((i) => [i.kind, i.daysLeft]), [['domain', -2], ['server', 10], ['service', 30]]);
    assert.equal(mine[0].isOverdue, true);
    assert.ok(overdue >= 1);
    assert.equal(mine[2].serviceType, 'database');
    assert.equal(mine[1].contractPrice, '20.00');
    const dates = items.map((i) => i.date);
    assert.deepEqual(dates, [...dates].sort());

    const asPm = await api('get', '/infrastructure/renewals?days=60', 'pm');
    assert.equal(asPm.status, 200);
    assert.equal(asPm.body.data.items.find((i) => i.id === server.body.data.id).contractPrice, undefined);
    assert.equal((await api('get', '/infrastructure/renewals', 'sales')).status, 403);
    assert.equal((await api('get', '/infrastructure/renewals?days=999')).status, 422);
  });
});
