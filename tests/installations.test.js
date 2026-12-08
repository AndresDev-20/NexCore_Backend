'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const { sequelize, Company, Client, Server, Product, ProductManifest, ProductPlan, ProductInstallation, ProductTenant, AuditLog } = require('../src/api/models');
const { decryptSecret, hashSecret } = require('../src/services/installation-credentials.service');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const trackedUsers = [];
const tokens = {};
const otherCompanies = [];
const created = { clients: [], servers: [] };
let nexoon;

async function loginAs(roleSlug, key) {
  const entry = await createTestUser({ role: roleSlug });
  trackedUsers.push(entry);
  const res = await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password });
  tokens[key] = res.body.data.accessToken;
}

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  await loginAs('admin', 'admin');
  await loginAs('finance', 'finance');
  await loginAs('developer', 'dev');
});

after(async () => {
  const companyIds = [nexoon.id, ...otherCompanies.map((c) => c.id)];
  const products = await Product.findAll({ where: { companyId: companyIds }, attributes: ['id'] });
  const productIds = products.map((p) => p.id);
  const installations = await ProductInstallation.findAll({ where: { productId: productIds }, attributes: ['id'] });
  await ProductTenant.destroy({ where: { installationId: installations.map((i) => i.id) } });
  await ProductInstallation.destroy({ where: { productId: productIds } });
  await ProductPlan.destroy({ where: { productId: productIds } });
  await Product.update({ currentManifestId: null }, { where: { id: productIds } });
  await ProductManifest.destroy({ where: { productId: productIds } });
  await Product.destroy({ where: { id: productIds } });
  await Server.destroy({ where: { id: created.servers } });
  await Client.destroy({ where: { id: created.clients }, force: true });
  await AuditLog.destroy({ where: { companyId: nexoon.id, entityType: ['product', 'product_plan', 'product_installation'] } });
  await removeTestUsers(trackedUsers);
  await Company.destroy({ where: { id: otherCompanies.map((c) => c.id) } });
  await sequelize.close();
});

const api = (method, path, who = 'admin') => request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);
/** Llamada de un producto con sus credenciales. */
const product = (method, path, creds) => request(app)[method](`/api/v1/integrations${path}`).set('Authorization', `Bearer ${creds.installationId}.${creds.installationSecret}`);

const unique = () => randomUUID().slice(0, 8);

async function newClient() {
  const client = await Client.create({ companyId: nexoon.id, type: 'company', name: `Cliente ${unique()}`, status: 'client' });
  created.clients.push(client.id);
  return client;
}

function sampleManifest(code, overrides = {}) {
  return {
    manifestVersion: 1,
    productCode: code,
    productName: 'NexPOS',
    productVersion: '2.4.1',
    trialDays: 14,
    features: [{ key: 'sales.basic', name: 'Ventas' }, { key: 'reports.export', name: 'Exportar reportes' }],
    limits: [{ key: 'max_users', name: 'Usuarios' }],
    plans: {
      basic: { name: 'Básico', features: ['sales.basic'], limits: { max_users: 2 } },
      advanced: { name: 'Avanzado', features: ['*'], limits: { max_users: null } },
    },
    usageMetrics: ['users', 'branches'],
    ...overrides,
  };
}

async function newProduct() {
  const code = `nex${unique()}`;
  const res = await api('post', '/products').send({ code, name: `Producto ${code}` });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}

async function newInstallation(extra = {}) {
  const productId = extra.productId ?? (await newProduct()).id;
  const res = await api('post', '/installations').send({
    productId,
    name: `Instalación ${unique()}`,
    baseUrl: 'https://pos.cliente.co',
    tenancy: 'single',
    environment: 'production',
    ...extra,
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}

describe('Instalaciones', () => {
  it('crea una instalación single-tenant: credenciales una sola vez, secreto en hash y cifrado, tenant default con su cliente', async () => {
    const client = await newClient();
    const server = await Server.create({ companyId: nexoon.id, name: `VPS ${unique()}`, kind: 'vps' });
    created.servers.push(server.id);
    const { installation, credentials } = await newInstallation({ clientId: client.id, serverId: server.id, baseUrl: 'https://pos.cliente.co/app/' });

    assert.equal(installation.baseUrl, 'https://pos.cliente.co/app');
    assert.equal(installation.webhookUrl, 'https://pos.cliente.co/app/api/nexcore/webhook');
    assert.equal(installation.client.id, client.id);
    assert.equal(installation.server.id, server.id);
    assert.equal(installation.connection.state, 'never');
    assert.equal(credentials.installationId, installation.id);
    assert.match(credentials.installationSecret, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(credentials.env.NEXCORE_INSTALLATION_SECRET, credentials.installationSecret);
    assert.equal(installation.secretHint, credentials.installationSecret.slice(-4));
    assert.deepEqual(installation.tenants.map((t) => [t.tenantRef, t.client?.id]), [['default', client.id]]);

    const row = await ProductInstallation.findByPk(installation.id);
    assert.equal(row.secretHash, hashSecret(credentials.installationSecret));
    assert.notEqual(row.secretCiphertext, credentials.installationSecret);
    assert.equal(decryptSecret(row.secretCiphertext), credentials.installationSecret);

    // Ni el detalle ni la auditoría llevan el secreto.
    const detail = await api('get', `/installations/${installation.id}`, 'finance');
    assert.equal(detail.status, 200);
    assert.ok(!JSON.stringify(detail.body).includes(credentials.installationSecret));
    assert.ok(!JSON.stringify(detail.body).includes(row.secretHash));
    const log = await AuditLog.findOne({ where: { entityType: 'product_installation', entityId: installation.id, action: 'product_installation.created' } });
    assert.ok(!JSON.stringify(log.toJSON()).includes(credentials.installationSecret));
  });

  it('valida la URL, el tipo y el producto; respeta los permisos', async () => {
    const productRow = await newProduct();
    const base = { productId: productRow.id, name: `I-${unique()}`, tenancy: 'single', environment: 'production' };
    assert.equal((await api('post', '/installations').send({ ...base, baseUrl: 'http://pos.cliente.co' })).status, 422);
    assert.equal((await api('post', '/installations').send({ ...base, baseUrl: 'https://pos.cliente.co?x=1' })).status, 422);
    assert.equal((await api('post', '/installations').send({ ...base, baseUrl: 'https://user:pw@pos.cliente.co' })).status, 422);
    assert.equal((await api('post', '/installations').send({ ...base, baseUrl: 'ftp://pos.cliente.co' })).status, 422);
    const client = await newClient();
    const multiWithClient = await api('post', '/installations').send({ ...base, tenancy: 'multi', clientId: client.id, baseUrl: 'https://saas.nexoon.co' });
    assert.equal(multiWithClient.status, 422);
    assert.equal(multiWithClient.body.error.details[0].field, 'clientId');

    const staging = await api('post', '/installations').send({ ...base, environment: 'staging', baseUrl: 'http://localhost:3000' });
    assert.equal(staging.status, 201);
    const dup = await api('post', '/installations').send({ ...base, name: base.name, environment: 'staging', baseUrl: 'http://localhost:3001' });
    assert.equal(dup.status, 409);

    assert.equal((await api('post', '/installations', 'finance').send({ ...base, name: 'x', baseUrl: 'https://a.co' })).status, 403);
    assert.equal((await api('get', '/installations', 'dev')).status, 403);
    assert.equal((await api('get', `/installations?productId=${productRow.id}`, 'finance')).body.data.length, 1);

    await api('patch', `/products/${productRow.id}`).send({ status: 'retired' });
    assert.equal((await api('post', '/installations').send({ ...base, name: `I-${unique()}`, baseUrl: 'https://b.co' })).status, 409);
  });

  it('edita: cambiar el cliente cambia el del tenant default; el ambiente de producción exige https; el tipo no cambia', async () => {
    const { installation } = await newInstallation({ environment: 'development', baseUrl: 'http://localhost:4000' });
    const client = await newClient();
    const res = await api('patch', `/installations/${installation.id}`).send({ clientId: client.id, tenancy: 'multi', name: 'POS Clínica' });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.tenancy, 'single');
    assert.equal(res.body.data.name, 'POS Clínica');
    assert.equal(res.body.data.tenants[0].client.id, client.id);
    const toProd = await api('patch', `/installations/${installation.id}`).send({ environment: 'production' });
    assert.equal(toProd.status, 422);
    assert.equal(toProd.body.error.details[0].field, 'baseUrl');
    const ok = await api('patch', `/installations/${installation.id}`).send({ environment: 'production', baseUrl: 'https://pos.clinica.co' });
    assert.equal(ok.status, 200);

    const byClient = await api('get', `/installations?clientId=${client.id}`);
    assert.deepEqual(byClient.body.data.map((i) => i.id), [installation.id]);
  });

  it('no deja ver ni editar instalaciones de otra empresa (404)', async () => {
    const company = await Company.create({ name: 'Ajena', slug: `ajena-${unique()}` });
    otherCompanies.push(company);
    const foreignProduct = await Product.create({ companyId: company.id, code: `ajeno${unique()}`, name: 'Ajeno' });
    const res = await api('post', '/installations').send({ productId: foreignProduct.id, name: 'Ajena', baseUrl: 'https://x.co', tenancy: 'single', environment: 'production' });
    assert.equal(res.status, 404);
    const { sealSecret, generateSecret } = require('../src/services/installation-credentials.service');
    const foreign = await ProductInstallation.create({
      companyId: company.id,
      productId: foreignProduct.id,
      name: 'Ajena',
      baseUrl: 'https://x.co',
      tenancy: 'single',
      environment: 'production',
      ...sealSecret(generateSecret()),
    });
    assert.equal((await api('get', `/installations/${foreign.id}`)).status, 404);
    assert.equal((await api('patch', `/installations/${foreign.id}`).send({ notes: 'x' })).status, 404);
    assert.equal((await api('post', `/installations/${foreign.id}/rotate-secret`)).status, 404);
  });
});

describe('API de los productos: autenticación', () => {
  it('rechaza sin credenciales, con formato inválido, con secreto incorrecto o de una instalación inexistente (401)', async () => {
    const { credentials } = await newInstallation();
    const body = { productVersion: '1.0.0', environment: 'production' };
    assert.equal((await request(app).post('/api/v1/integrations/heartbeat').send(body)).status, 401);
    const bad = await request(app).post('/api/v1/integrations/heartbeat').set('Authorization', 'Bearer cualquier-cosa').send(body);
    assert.equal(bad.status, 401);
    assert.equal(bad.body.error.message, 'Credenciales de instalación inválidas');
    const wrong = { ...credentials, installationSecret: `${credentials.installationSecret.slice(0, -1)}${credentials.installationSecret.endsWith('A') ? 'B' : 'A'}` };
    assert.equal((await product('post', '/heartbeat', wrong).send(body)).status, 401);
    assert.equal((await product('post', '/heartbeat', { ...credentials, installationId: randomUUID() }).send(body)).status, 401);
    // Un token de usuario no sirve para la API de los productos.
    assert.equal((await api('post', '/integrations/heartbeat').send(body)).status, 401);
    assert.equal((await product('post', '/heartbeat', credentials).send(body)).status, 204);
  });

  it('rotar el secreto invalida el anterior; revocar invalida todo y deja solo las notas editables', async () => {
    const { installation, credentials } = await newInstallation();
    const body = { productVersion: '1.0.0', environment: 'production' };
    const rotated = await api('post', `/installations/${installation.id}/rotate-secret`);
    assert.equal(rotated.status, 200);
    assert.equal(rotated.headers['cache-control'], 'no-store');
    const fresh = rotated.body.data.credentials;
    assert.notEqual(fresh.installationSecret, credentials.installationSecret);
    assert.equal((await product('post', '/heartbeat', credentials).send(body)).status, 401);
    assert.equal((await product('post', '/heartbeat', fresh).send(body)).status, 204);
    const log = await AuditLog.findOne({ where: { entityType: 'product_installation', entityId: installation.id, action: 'product_installation.secret_rotated' } });
    assert.deepEqual(log.newValues, { secretHint: fresh.installationSecret.slice(-4) });

    assert.equal((await api('post', `/installations/${installation.id}/revoke`).send({})).status, 422);
    const revoked = await api('post', `/installations/${installation.id}/revoke`).send({ reason: 'Cliente terminó el contrato' });
    assert.equal(revoked.body.data.status, 'revoked');
    assert.equal(revoked.body.data.connection.state, 'revoked');
    assert.equal((await product('post', '/heartbeat', fresh).send(body)).status, 401);
    assert.equal((await api('post', `/installations/${installation.id}/rotate-secret`)).status, 409);
    assert.equal((await api('patch', `/installations/${installation.id}`).send({ name: 'Otra' })).status, 409);
    assert.equal((await api('patch', `/installations/${installation.id}`).send({ notes: 'Datos exportados' })).status, 200);
    assert.equal((await api('get', '/installations?status=all&search=' + encodeURIComponent(installation.name))).body.data.length, 1);
    assert.equal((await api('get', '/installations?search=' + encodeURIComponent(installation.name))).body.data.length, 0);
  });
});

describe('API de los productos: manifiesto y heartbeat', () => {
  it('PUT /manifest: el de producción pasa a vigente; el de staging se guarda sin cambiar el vigente', async () => {
    const productRow = await newProduct();
    const prod = (await newInstallation({ productId: productRow.id })).credentials;
    const staging = (await newInstallation({ productId: productRow.id, environment: 'staging', baseUrl: 'https://staging.nexoon.co' })).credentials;

    const first = await product('put', '/manifest', prod).send(sampleManifest(productRow.code));
    assert.equal(first.status, 200);
    assert.equal(first.body.data.accepted, true);
    assert.match(first.body.data.manifestHash, /^[0-9a-f]{64}$/);

    const beta = await product('put', '/manifest', staging).send(sampleManifest(productRow.code, { productVersion: '3.0.0-beta.1' }));
    assert.equal(beta.status, 200);
    const detail = await api('get', `/products/${productRow.id}`);
    assert.equal(detail.body.data.currentManifest.productVersion, '2.4.1');
    const history = await api('get', `/products/${productRow.id}/manifests`);
    assert.deepEqual(history.body.data.map((m) => [m.productVersion, m.source, m.isCurrent]), [['3.0.0-beta.1', 'installation', false], ['2.4.1', 'installation', true]]);

    const inst = await ProductInstallation.findByPk(staging.installationId, { include: [{ model: ProductManifest, as: 'manifest' }] });
    assert.equal(inst.manifest.productVersion, '3.0.0-beta.1');
    assert.equal(inst.reportedVersion, '3.0.0-beta.1');

    const other = await product('put', '/manifest', prod).send(sampleManifest('otro-producto'));
    assert.equal(other.status, 422);
    assert.equal((await product('put', '/manifest', prod).send([1, 2])).status, 422);
  });

  it('un manifiesto de staging es el vigente si el producto aún no tenía', async () => {
    const productRow = await newProduct();
    const { credentials } = await newInstallation({ productId: productRow.id, environment: 'development', baseUrl: 'http://localhost:3000' });
    await product('put', '/manifest', credentials).send(sampleManifest(productRow.code));
    const detail = await api('get', `/products/${productRow.id}`);
    assert.equal(detail.body.data.currentManifest.productVersion, '2.4.1');
  });

  it('heartbeat multi-tenant: crea tenants, guarda solo las métricas declaradas y marca la conexión', async () => {
    const productRow = await newProduct();
    const { installation, credentials } = await newInstallation({ productId: productRow.id, tenancy: 'multi', baseUrl: 'https://saas.nexoon.co' });
    assert.deepEqual(installation.tenants, []);
    await product('put', '/manifest', credentials).send(sampleManifest(productRow.code));

    const res = await product('post', '/heartbeat', credentials).send({
      productVersion: '2.4.1',
      environment: 'production',
      startedAt: '2026-11-17T21:00:00Z',
      tenants: [
        { tenantRef: 'clinica-sol', usage: { users: 4, branches: 1, secret_metric: 9 } },
        { tenantRef: 'ferreteria.42', usage: { users: 2 } },
      ],
    });
    assert.equal(res.status, 204, JSON.stringify(res.body));

    const second = await product('post', '/heartbeat', credentials).send({
      productVersion: '2.4.2',
      environment: 'production',
      tenants: [{ tenantRef: 'clinica-sol', usage: { users: 5, branches: 1 } }],
    });
    assert.equal(second.status, 204);

    const detail = await api('get', `/installations/${installation.id}`, 'finance');
    const data = detail.body.data;
    assert.equal(data.connection.state, 'online');
    assert.equal(data.connection.reportedVersion, '2.4.2');
    assert.equal(data.connection.reportedEnvironment, 'production');
    assert.equal(data.tenantCount, 2);
    const clinica = data.tenants.find((t) => t.tenantRef === 'clinica-sol');
    assert.deepEqual(clinica.usage, { users: 5, branches: 1 });
    assert.equal(clinica.client, null);
    assert.ok(clinica.firstSeenAt < clinica.lastSeenAt || clinica.firstSeenAt === clinica.lastSeenAt);
    const ferreteria = data.tenants.find((t) => t.tenantRef === 'ferreteria.42');
    assert.deepEqual(ferreteria.usage, { users: 2 });
  });

  it('heartbeat: rechaza tenants repetidos, otros tenants en single-tenant y datos inválidos', async () => {
    const multi = (await newInstallation({ tenancy: 'multi', baseUrl: 'https://saas.nexoon.co' })).credentials;
    const single = (await newInstallation()).credentials;
    const base = { productVersion: '1.0.0', environment: 'production' };
    const repeated = await product('post', '/heartbeat', multi).send({ ...base, tenants: [{ tenantRef: 'a' }, { tenantRef: 'a' }] });
    assert.equal(repeated.status, 422);
    const otherRef = await product('post', '/heartbeat', single).send({ ...base, tenants: [{ tenantRef: 'otro' }] });
    assert.equal(otherRef.status, 422);
    assert.equal((await product('post', '/heartbeat', single).send({ ...base, tenants: [{ tenantRef: 'default', usage: { users: 3 } }] })).status, 204);
    const badVersion = await product('post', '/heartbeat', multi).send({ productVersion: 'v1', environment: 'production' });
    assert.equal(badVersion.status, 422);
    const badUsage = await product('post', '/heartbeat', multi).send({ ...base, tenants: [{ tenantRef: 'a', usage: { users: -1 } }] });
    assert.equal(badUsage.status, 422);
    const badRef = await product('post', '/heartbeat', multi).send({ ...base, tenants: [{ tenantRef: '../x' }] });
    assert.equal(badRef.status, 422);

    const singleTenants = await ProductTenant.findAll({ where: { installationId: single.installationId } });
    assert.deepEqual(singleTenants.map((t) => [t.tenantRef, t.usage]), [['default', { users: 3 }]]);
  });
});
