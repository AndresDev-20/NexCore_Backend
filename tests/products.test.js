'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const { sequelize, Company, Category, Project, Product, ProductManifest, ProductPlan, AuditLog } = require('../src/api/models');
const { validateManifest, resolvePlan } = require('../src/services/product-manifest.service');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const trackedUsers = [];
const tokens = {};
const otherCompanies = [];
const created = { projects: [] };
let nexoon;
let incomeCategory;
let expenseCategory;

async function loginAs(roleSlug, key) {
  const entry = await createTestUser({ role: roleSlug });
  trackedUsers.push(entry);
  const res = await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password });
  tokens[key] = res.body.data.accessToken;
}

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  incomeCategory = await Category.findOne({ where: { companyId: nexoon.id, type: 'income', isActive: true } });
  expenseCategory = await Category.findOne({ where: { companyId: nexoon.id, type: 'expense', isActive: true } });
  await loginAs('admin', 'admin'); // products.* y licenses.*
  await loginAs('finance', 'finance'); // products.read, licenses.read
  await loginAs('sales', 'sales'); // products.read, licenses.read y licenses.manage
  await loginAs('project_manager', 'pm'); // products.read
  await loginAs('developer', 'dev'); // sin productos
});

after(async () => {
  const companyIds = [nexoon.id, ...otherCompanies.map((c) => c.id)];
  const products = await Product.findAll({ where: { companyId: companyIds }, attributes: ['id'] });
  const productIds = products.map((p) => p.id);
  await ProductPlan.destroy({ where: { productId: productIds } });
  await Product.update({ currentManifestId: null }, { where: { id: productIds } });
  await ProductManifest.destroy({ where: { productId: productIds } });
  await Product.destroy({ where: { id: productIds } });
  await Project.destroy({ where: { id: created.projects } });
  await AuditLog.destroy({ where: { companyId: nexoon.id, entityType: ['product', 'product_plan'] } });
  await removeTestUsers(trackedUsers);
  await Company.destroy({ where: { id: otherCompanies.map((c) => c.id) } });
  await sequelize.close();
});

const api = (method, path, who = 'admin') =>
  request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);

const unique = () => randomUUID().slice(0, 8);

/** Manifiesto válido del contrato v1 (sección 3). */
function sampleManifest(code, overrides = {}) {
  return {
    manifestVersion: 1,
    productCode: code,
    productName: 'NexPOS',
    productVersion: '2.4.1',
    trialDays: 14,
    features: [
      { key: 'sales.basic', name: 'Ventas', description: 'Registrar ventas y facturas' },
      { key: 'reports.export', name: 'Exportar reportes' },
      { key: 'inventory.multi_warehouse', name: 'Varias bodegas' },
    ],
    limits: [
      { key: 'max_users', name: 'Usuarios', unit: 'usuarios' },
      { key: 'max_branches', name: 'Sucursales' },
    ],
    plans: {
      basic: { name: 'Básico', features: ['sales.basic'], limits: { max_users: 2, max_branches: 1 } },
      intermediate: { name: 'Intermedio', features: ['sales.basic', 'reports.export'], limits: { max_users: 5, max_branches: 3 } },
      advanced: { name: 'Avanzado', features: ['*'], limits: { max_users: null, max_branches: null } },
    },
    usageMetrics: ['users', 'branches'],
    ...overrides,
  };
}

async function newProduct(extra = {}) {
  const code = `nex${unique()}`;
  const res = await api('post', '/products').send({ code, name: `Producto ${code}`, ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}

async function productWithManifest(manifestOverrides = {}) {
  const product = await newProduct();
  const res = await api('post', `/products/${product.id}/manifests`).send({ manifest: sampleManifest(product.code, manifestOverrides) });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return product;
}

const priceBody = (extra = {}) => ({ planCode: 'basic', billingCycle: 'monthly', currencyCode: 'COP', subtotal: '150000', taxAmount: '28500', categoryId: incomeCategory.id, ...extra });

describe('Productos: catálogo', () => {
  it('crea un producto con código en minúsculas, proyecto opcional y auditoría', async () => {
    const project = await Project.create({ companyId: nexoon.id, code: `T-${unique()}`, name: 'NexPOS', category: 'other', currencyCode: 'COP' });
    created.projects.push(project.id);
    const code = `NexPos-${unique()}`;
    const res = await api('post', '/products').send({ code, name: '  NexPOS   web ', description: 'Punto de venta', projectId: project.id });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const product = res.body.data;
    assert.equal(product.code, code.toLowerCase());
    assert.equal(product.name, 'NexPOS web');
    assert.equal(product.status, 'active');
    assert.equal(product.project.id, project.id);
    assert.equal(product.currentManifest, null);
    assert.deepEqual(product.plans, []);
    const byProject = await api('get', `/products?projectId=${project.id}`);
    assert.deepEqual(byProject.body.data.map((p) => p.id), [product.id]);
    assert.equal((await api('get', '/products?projectId=x')).status, 422);
    const log = await AuditLog.findOne({ where: { companyId: nexoon.id, entityType: 'product', entityId: product.id, action: 'product.created' } });
    assert.ok(log);
  });

  it('rechaza un código inválido (422) o repetido (409)', async () => {
    const bad = await api('post', '/products').send({ code: '1-pos', name: 'Malo' });
    assert.equal(bad.status, 422);
    assert.equal(bad.body.error.details[0].field, 'code');
    const product = await newProduct();
    const dup = await api('post', '/products').send({ code: product.code.toUpperCase(), name: 'Otro' });
    assert.equal(dup.status, 409);
  });

  it('respeta los permisos: Desarrollador no ve productos; Finanzas, Comercial y PM leen sin gestionar', async () => {
    const product = await newProduct();
    assert.equal((await api('get', '/products', 'dev')).status, 403);
    for (const who of ['finance', 'sales', 'pm']) {
      assert.equal((await api('get', `/products/${product.id}`, who)).status, 200, who);
      assert.equal((await api('post', '/products', who).send({ code: `x${unique()}`, name: 'No' })).status, 403, who);
      assert.equal((await api('post', `/products/${product.id}/manifests`, who).send({ manifest: sampleManifest(product.code) })).status, 403, who);
    }
  });

  it('no deja ver productos de otra empresa (404)', async () => {
    const company = await Company.create({ name: 'Ajena', slug: `ajena-${unique()}` });
    otherCompanies.push(company);
    const foreign = await Product.create({ companyId: company.id, code: `ajeno${unique()}`, name: 'Ajeno' });
    assert.equal((await api('get', `/products/${foreign.id}`)).status, 404);
    assert.equal((await api('patch', `/products/${foreign.id}`).send({ name: 'Mío' })).status, 404);
    const list = await api('get', `/products?search=${foreign.code}`);
    assert.equal(list.body.data.length, 0);
  });

  it('retira y reactiva un producto: fecha de retiro, filtro del listado y sin precios nuevos', async () => {
    const product = await productWithManifest();
    const retired = await api('patch', `/products/${product.id}`).send({ status: 'retired' });
    assert.equal(retired.status, 200);
    assert.ok(retired.body.data.retiredOn);
    const active = await api('get', `/products?search=${product.code}`);
    assert.equal(active.body.data.length, 0);
    const all = await api('get', `/products?search=${product.code}&includeRetired=true`);
    assert.equal(all.body.data.length, 1);
    assert.equal((await api('post', `/products/${product.id}/prices`).send(priceBody())).status, 409);
    const back = await api('patch', `/products/${product.id}`).send({ status: 'active' });
    assert.equal(back.body.data.retiredOn, null);
    const log = await AuditLog.findOne({ where: { entityType: 'product', entityId: product.id, action: 'product.retired' } });
    assert.ok(log);
  });
});

describe('Productos: manifiestos', () => {
  it('valida el manifiesto y devuelve todos los errores con su ruta', () => {
    const manifest = sampleManifest('nexpos', {
      manifestVersion: 2,
      productVersion: 'v2',
      features: [
        { key: 'sales.basic', name: 'Ventas' },
        { key: 'sales.basic', name: 'Repetida' },
      ],
      plans: {
        basic: { name: 'Básico', features: ['sales.basic', 'no.existe'], limits: { max_users: 2 } },
        advanced: { name: 'Avanzado', features: ['*', 'sales.basic'], limits: { max_users: -1, max_branches: null, otro: 1 } },
        premium: { name: 'Premium', features: [], limits: {} },
      },
    });
    let error;
    try {
      validateManifest(manifest, { productCode: 'nexpos' });
    } catch (e) {
      error = e;
    }
    assert.equal(error?.statusCode, 422);
    const fields = error.details.map((d) => d.field);
    for (const field of [
      'manifest.manifestVersion',
      'manifest.productVersion',
      'manifest.features[1].key',
      'manifest.plans',
      'manifest.plans.basic.features[1]',
      'manifest.plans.basic.limits.max_branches',
      'manifest.plans.advanced.features',
      'manifest.plans.advanced.limits.otro',
      'manifest.plans.advanced.limits.max_users',
    ]) {
      assert.ok(fields.includes(field), `falta el error de ${field}: ${fields.join(' | ')}`);
    }
  });

  it('resuelve los planes: "*" son todas las funcionalidades y null es ilimitado', () => {
    const { manifest } = validateManifest(sampleManifest('nexpos'));
    assert.deepEqual(resolvePlan(manifest, 'advanced'), {
      code: 'advanced',
      name: 'Avanzado',
      features: ['sales.basic', 'reports.export', 'inventory.multi_warehouse'],
      limits: { max_users: null, max_branches: null },
    });
    assert.deepEqual(resolvePlan(manifest, 'basic').features, ['sales.basic']);
    const { manifest: twoPlans } = validateManifest(sampleManifest('nexpos', { plans: { basic: sampleManifest('nexpos').plans.basic } }));
    assert.equal(resolvePlan(twoPlans, 'advanced'), null);
  });

  it('el mismo contenido (otro orden y espacios) tiene el mismo hash; los campos desconocidos no cuentan', () => {
    const a = validateManifest(sampleManifest('nexpos'));
    const reordered = JSON.parse(JSON.stringify({ ...sampleManifest('nexpos'), extra: 'ignorado' }));
    const shuffled = Object.fromEntries(Object.entries(reordered).reverse());
    shuffled.productName = '  NexPOS ';
    const b = validateManifest(shuffled);
    assert.equal(a.hash, b.hash);
    assert.equal(b.manifest.extra, undefined);
    const c = validateManifest(sampleManifest('nexpos', { productVersion: '2.4.2' }));
    assert.notEqual(a.hash, c.hash);
  });

  it('rechaza un manifiesto de otro producto', async () => {
    const product = await newProduct();
    const res = await api('post', `/products/${product.id}/manifests`).send({ manifest: sampleManifest('otro-producto') });
    assert.equal(res.status, 422);
    assert.equal(res.body.error.details[0].field, 'manifest.productCode');
    const missing = await api('post', `/products/${product.id}/manifests`).send({});
    assert.equal(missing.status, 422);
  });

  it('guarda el historial: nuevo → vigente; repetido → no se duplica; uno anterior no cambia el vigente', async () => {
    const product = await newProduct();
    const path = `/products/${product.id}/manifests`;
    const first = await api('post', path).send({ manifest: sampleManifest(product.code) });
    assert.equal(first.status, 201);
    assert.deepEqual({ isNew: first.body.data.isNew, isCurrent: first.body.data.isCurrent }, { isNew: true, isCurrent: true });

    const again = await api('post', path).send({ manifest: sampleManifest(product.code) });
    assert.equal(again.status, 200);
    assert.equal(again.body.data.isNew, false);
    assert.equal(again.body.data.manifestHash, first.body.data.manifestHash);

    const second = await api('post', path).send({ manifest: sampleManifest(product.code, { productVersion: '2.5.0' }) });
    assert.equal(second.status, 201);
    const old = await api('post', path).send({ manifest: sampleManifest(product.code) });
    assert.equal(old.status, 200);
    assert.deepEqual({ isNew: old.body.data.isNew, isCurrent: old.body.data.isCurrent }, { isNew: false, isCurrent: false });

    const detail = await api('get', `/products/${product.id}`, 'finance');
    assert.equal(detail.body.data.currentManifest.productVersion, '2.5.0');
    assert.deepEqual(detail.body.data.currentManifest.planCodes, ['basic', 'intermediate', 'advanced']);

    const history = await api('get', path, 'pm');
    assert.equal(history.status, 200);
    assert.equal(history.body.data.length, 2);
    assert.deepEqual(history.body.data.map((m) => [m.productVersion, m.isCurrent, m.source]), [['2.5.0', true, 'upload'], ['2.4.1', false, 'upload']]);
    assert.ok(history.body.data[0].uploadedBy.fullName);

    const one = await api('get', `${path}/${history.body.data[1].id}`, 'sales');
    assert.equal(one.status, 200);
    assert.equal(one.body.data.content.productVersion, '2.4.1');
    const advanced = one.body.data.plans.find((p) => p.code === 'advanced');
    assert.equal(advanced.allFeatures, true);
    assert.equal(advanced.features.length, 3);
    assert.deepEqual(advanced.limits.map((l) => [l.key, l.value]), [['max_users', null], ['max_branches', null]]);

    const logs = await AuditLog.count({ where: { entityType: 'product', entityId: product.id, action: 'product_manifest.received' } });
    assert.equal(logs, 2);
  });

  it('el código del producto no cambia después del primer manifiesto', async () => {
    const product = await newProduct();
    const renamed = await api('patch', `/products/${product.id}`).send({ code: `${product.code}x` });
    assert.equal(renamed.status, 200);
    await api('post', `/products/${product.id}/manifests`).send({ manifest: sampleManifest(`${product.code}x`) });
    const blocked = await api('patch', `/products/${product.id}`).send({ code: product.code });
    assert.equal(blocked.status, 409);
  });
});

describe('Productos: precios de los planes', () => {
  it('exige manifiesto, plan declarado, categoría de ingreso y moneda activa', async () => {
    const bare = await newProduct();
    const noManifest = await api('post', `/products/${bare.id}/prices`).send(priceBody());
    assert.equal(noManifest.status, 422);
    assert.match(noManifest.body.error.details[0].message, /manifiesto/);

    const product = await productWithManifest({ plans: { basic: sampleManifest('x').plans.basic } });
    const undeclared = await api('post', `/products/${product.id}/prices`).send(priceBody({ planCode: 'advanced' }));
    assert.equal(undeclared.status, 422);
    const expense = await api('post', `/products/${product.id}/prices`).send(priceBody({ categoryId: expenseCategory.id }));
    assert.equal(expense.status, 422);
    const inactive = await api('post', `/products/${product.id}/prices`).send(priceBody({ currencyCode: 'GBP' }));
    assert.equal(inactive.status, 422);
    const zero = await api('post', `/products/${product.id}/prices`).send(priceBody({ subtotal: '0', taxAmount: '0' }));
    assert.equal(zero.status, 422);
  });

  it('crea precios por periodicidad y moneda, con total y equivalente mensual; no repite', async () => {
    const product = await productWithManifest();
    const monthly = await api('post', `/products/${product.id}/prices`).send(priceBody());
    assert.equal(monthly.status, 201, JSON.stringify(monthly.body));
    assert.deepEqual(
      { total: monthly.body.data.total, monthly: monthly.body.data.monthlyAmount, plan: monthly.body.data.planName, inManifest: monthly.body.data.inManifest },
      { total: '178500.00', monthly: '150000.00', plan: 'Básico', inManifest: true }
    );
    const annual = await api('post', `/products/${product.id}/prices`).send(priceBody({ billingCycle: 'annual', subtotal: '1500000', taxAmount: '0' }));
    assert.equal(annual.body.data.monthlyAmount, '125000.00');
    const usd = await api('post', `/products/${product.id}/prices`).send(priceBody({ currencyCode: 'usd', subtotal: '39.99', taxAmount: '0' }));
    assert.equal(usd.status, 201);
    assert.equal(usd.body.data.currencyCode, 'USD');
    const dup = await api('post', `/products/${product.id}/prices`).send(priceBody({ subtotal: '1' }));
    assert.equal(dup.status, 409);

    const detail = await api('get', `/products/${product.id}`, 'sales');
    const basic = detail.body.data.plans.find((p) => p.code === 'basic');
    assert.deepEqual(basic.prices.map((p) => [p.billingCycle, p.currencyCode]), [['monthly', 'COP'], ['monthly', 'USD'], ['annual', 'COP']]);
    assert.deepEqual(basic.features.map((f) => f.name), ['Ventas']);
    const list = await api('get', `/products?search=${product.code}`, 'pm');
    assert.equal(list.body.data[0].activePriceCount, 3);
  });

  it('edita importes y categoría, desactiva y reactiva; plan, periodicidad y moneda no cambian', async () => {
    const product = await productWithManifest();
    const price = (await api('post', `/products/${product.id}/prices`).send(priceBody())).body.data;
    const path = `/products/${product.id}/prices/${price.id}`;

    const edited = await api('patch', path).send({ subtotal: '160000', planCode: 'advanced', currencyCode: 'USD' });
    assert.equal(edited.status, 200);
    assert.deepEqual([edited.body.data.subtotal, edited.body.data.total, edited.body.data.planCode, edited.body.data.currencyCode], ['160000.00', '188500.00', 'basic', 'COP']);

    const off = await api('patch', path).send({ isActive: false });
    assert.equal(off.body.data.isActive, false);
    assert.equal((await api('get', `/products/${product.id}/prices`)).body.data.length, 0);
    assert.equal((await api('get', `/products/${product.id}/prices?includeInactive=true`)).body.data.length, 1);
    assert.equal((await api('patch', path, 'finance').send({ isActive: true })).status, 403);
    const on = await api('patch', path).send({ isActive: true });
    assert.equal(on.body.data.isActive, true);

    const log = await AuditLog.findOne({ where: { entityType: 'product_plan', entityId: price.id, action: 'product_plan.updated' }, order: [['createdAt', 'ASC']] });
    assert.deepEqual(log.newValues, { subtotal: '160000.00' });
  });

  it('si un manifiesto nuevo quita un plan, sus precios se conservan marcados y no se reactivan', async () => {
    const product = await productWithManifest();
    const price = (await api('post', `/products/${product.id}/prices`).send(priceBody({ planCode: 'intermediate' }))).body.data;
    await api('patch', `/products/${product.id}/prices/${price.id}`).send({ isActive: false });
    const base = sampleManifest(product.code);
    const res = await api('post', `/products/${product.id}/manifests`).send({
      manifest: { ...base, productVersion: '3.0.0', plans: { basic: base.plans.basic, advanced: base.plans.advanced } },
    });
    assert.equal(res.status, 201);

    const detail = await api('get', `/products/${product.id}`);
    assert.deepEqual(detail.body.data.plans.map((p) => p.code), ['basic', 'advanced']);
    assert.equal(detail.body.data.orphanPrices.length, 1);
    assert.equal(detail.body.data.orphanPrices[0].inManifest, false);
    assert.equal(detail.body.data.orphanPrices[0].planName, 'Intermedio');
    const reactivate = await api('patch', `/products/${product.id}/prices/${price.id}`).send({ isActive: true });
    assert.equal(reactivate.status, 422);
  });
});
