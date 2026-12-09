'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const {
  sequelize, Company, Role, Category, Client, Employee, Project, ProjectMember, Task, Contract, RecurringService,
  Product, ProductManifest, ProductPlan, ProductInstallation, ProductTenant, License, LicenseEvent, LicenseWebhookDelivery, AuditLog,
  Vendor, Payable, Receivable, ProjectMilestone, Permission, RolePermission,
} = require('../src/api/models');
const { compareDecimal, divideDecimal, subtractDecimal } = require('../src/utils/decimal');
const { periods } = require('../src/services/dashboard-finance.service');
const { rangeOf } = require('../src/services/dashboard-trends.service');
const { Op } = require('sequelize');
const { addDays } = require('../src/utils/dates');
const { today } = require('../src/services/finance-document.helpers');
const integration = require('../src/services/integration.service');
const { createTestUser, removeTestUsers } = require('./helpers/users');
const { payInFull, removePayments } = require('./helpers/payments');

const trackedUsers = [];
const tokens = {};
const users = {};
const created = { clients: [], employees: [], projects: [], products: [], roles: [], vendors: [], payables: [], receivables: [], milestones: [] };
let nexoon;
let day;
let incomeCategory;
let expenseCategory;

const unique = () => randomUUID().slice(0, 8);

async function loginAs(roleSlug, key) {
  const entry = await createTestUser({ role: roleSlug });
  trackedUsers.push(entry);
  users[key] = entry.user;
  const res = await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password });
  tokens[key] = res.body.data.accessToken;
}

const api = (method, path, who = 'admin') => request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);
const dashboard = async (who) => {
  const res = await api('get', '/dashboard', who);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.data;
};

async function newClient(extra = {}) {
  const client = await Client.create({ companyId: nexoon.id, type: 'company', name: `Cliente ${unique()}`, status: 'client', ...extra });
  created.clients.push(client.id);
  return client;
}
async function newEmployee(extra = {}) {
  const employee = await Employee.create({ companyId: nexoon.id, fullName: `Colaborador ${unique()}`, position: 'Dev', employmentType: 'employee', hireDate: '2026-01-01', ...extra });
  created.employees.push(employee.id);
  return employee;
}
async function newProject(extra = {}) {
  const project = await Project.create({ companyId: nexoon.id, code: `D-${unique()}`, name: 'Proyecto', category: 'other', currencyCode: 'COP', ...extra });
  created.projects.push(project.id);
  return project;
}

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  day = await today(nexoon.id);
  incomeCategory = await Category.findOne({ where: { companyId: nexoon.id, type: 'income', isActive: true } });
  expenseCategory = await Category.findOne({ where: { companyId: nexoon.id, type: 'expense', isActive: true } });
  for (const role of ['admin', 'finance', 'project_manager', 'developer', 'sales']) await loginAs(role, role);
  // Un rol propio sin dashboard.read.
  const role = await Role.create({ companyId: nexoon.id, slug: `sin_dashboard_${unique()}`, name: `Sin dashboard ${unique()}`, isSystem: false });
  created.roles.push(role.id);
  await loginAs(role.slug, 'nodash');
});

after(async () => {
  await ProjectMilestone.destroy({ where: { id: created.milestones } });
  await removePayments();
  await Payable.destroy({ where: { id: created.payables } });
  await Receivable.destroy({ where: { id: created.receivables } });
  await Vendor.destroy({ where: { id: created.vendors }, force: true });
  const licenses = await License.findAll({ where: { productId: created.products }, attributes: ['id'] });
  const licenseIds = licenses.map((l) => l.id);
  await LicenseWebhookDelivery.destroy({ where: { licenseId: licenseIds } });
  await LicenseEvent.destroy({ where: { licenseId: licenseIds } });
  await RecurringService.update({ licenseId: null }, { where: { licenseId: licenseIds } });
  await License.destroy({ where: { id: licenseIds } });
  const contracts = await Contract.findAll({ where: { clientId: created.clients }, attributes: ['id'] });
  await RecurringService.destroy({ where: { contractId: contracts.map((c) => c.id) } });
  await Contract.destroy({ where: { id: contracts.map((c) => c.id) } });
  const installations = await ProductInstallation.findAll({ where: { productId: created.products }, attributes: ['id'] });
  await LicenseWebhookDelivery.destroy({ where: { installationId: installations.map((i) => i.id) } });
  await ProductTenant.destroy({ where: { installationId: installations.map((i) => i.id) } });
  await ProductInstallation.destroy({ where: { productId: created.products } });
  await ProductPlan.destroy({ where: { productId: created.products } });
  await Product.update({ currentManifestId: null }, { where: { id: created.products } });
  await ProductManifest.destroy({ where: { productId: created.products } });
  await Product.destroy({ where: { id: created.products } });
  await Task.destroy({ where: { projectId: created.projects } });
  await ProjectMember.destroy({ where: { projectId: created.projects } });
  await Project.destroy({ where: { id: created.projects } });
  await Employee.destroy({ where: { id: created.employees } });
  await Client.destroy({ where: { id: created.clients }, force: true });
  await AuditLog.destroy({ where: { companyId: nexoon.id, entityType: ['product', 'product_plan', 'product_installation', 'license', 'contract', 'recurring_service'] } });
  await removeTestUsers(trackedUsers);
  await Role.destroy({ where: { id: created.roles } });
  await sequelize.close();
});

describe('Dashboard: acceso y secciones por rol', () => {
  it('exige sesión (401) y dashboard.read (403)', async () => {
    assert.equal((await request(app).get('/api/v1/dashboard')).status, 401);
    assert.equal((await api('get', '/dashboard', 'nodash')).status, 403);
  });

  it('cada rol recibe solo las secciones de los módulos que puede ver', async () => {
    const expected = {
      admin: ['projects', 'clients', 'myTasks', 'licenses'],
      finance: ['projects', 'clients', 'licenses'],
      project_manager: ['projects', 'clients', 'myTasks'],
      developer: ['projects', 'myTasks'],
      sales: ['projects', 'clients', 'licenses'],
    };
    for (const [who, keys] of Object.entries(expected)) {
      const data = await dashboard(who);
      assert.equal(data.today, day, who);
      assert.deepEqual(Object.keys(data.operations), keys, who);
    }
  });

  it('finanzas solo con dashboard.financial; el MRR también con contracts.read', async () => {
    const expected = { admin: ['finance', 'recurring'], finance: ['finance', 'recurring'], project_manager: ['recurring'], sales: ['recurring'], developer: [] };
    for (const [who, keys] of Object.entries(expected)) {
      const data = await dashboard(who);
      assert.deepEqual(Object.keys(data).filter((k) => k === 'finance' || k === 'recurring'), keys, who);
    }
  });
});

describe('Dashboard: indicadores operativos', () => {
  it('proyectos: todos con projects.read_all; el desarrollador solo los suyos', async () => {
    const before = (await dashboard('admin')).operations.projects;
    const dev = await newEmployee({ userId: users.developer.id });
    const live = await newProject({ status: 'production' });
    await newProject({ status: 'development' });
    await newProject({ status: 'maintenance', archivedAt: new Date() }); // archivado: no cuenta
    await ProjectMember.create({ companyId: nexoon.id, projectId: live.id, employeeId: dev.id, joinedAt: '2026-01-01' });

    const after = (await dashboard('admin')).operations.projects;
    assert.equal(after.scope, 'all');
    assert.equal(after.total - before.total, 2);
    assert.equal(after.active - before.active, 2);
    assert.equal(after.live - before.live, 1);
    assert.equal(after.byStatus.production - before.byStatus.production, 1);

    const own = (await dashboard('developer')).operations.projects;
    assert.deepEqual([own.scope, own.total, own.active, own.live], ['own', 1, 1, 1]);
  });

  it('clientes: activos y prospectos, sin archivados', async () => {
    const before = (await dashboard('sales')).operations.clients;
    await newClient();
    await newClient({ status: 'prospect' });
    await newClient({ archivedAt: new Date() });
    const after = (await dashboard('sales')).operations.clients;
    assert.equal(after.active - before.active, 1);
    assert.equal(after.prospects - before.prospects, 1);
    assert.equal(after.inactive, before.inactive);
  });

  it('mis tareas: abiertas, vencidas, por vencer en 7 días y en revisión, solo de proyectos visibles', async () => {
    // El Project Manager de prueba no tiene colaborador vinculado.
    assert.deepEqual((await dashboard('project_manager')).operations.myTasks, { linked: false, open: 0, overdue: 0, dueSoon: 0, inReview: 0 });

    const dev = await Employee.findOne({ where: { userId: users.developer.id } });
    const mine = await newProject({ status: 'development' });
    const hidden = await newProject({ status: 'development' }); // no es miembro: no lo ve
    const archived = await newProject({ status: 'development', archivedAt: new Date() });
    await ProjectMember.bulkCreate([
      { companyId: nexoon.id, projectId: mine.id, employeeId: dev.id, joinedAt: '2026-01-01' },
      { companyId: nexoon.id, projectId: archived.id, employeeId: dev.id, joinedAt: '2026-01-01' },
    ]);
    const task = (projectId, extra) => ({ companyId: nexoon.id, projectId, title: `T ${unique()}`, assigneeEmployeeId: dev.id, position: 1, ...extra });
    await Task.bulkCreate([
      task(mine.id, { dueDate: addDays(day, -1) }), // vencida
      task(mine.id, { dueDate: day }), // por vencer (hoy)
      task(mine.id, { dueDate: addDays(day, 6) }), // por vencer (día 7)
      task(mine.id, { dueDate: addDays(day, 7) }), // fuera de los 7 días
      task(mine.id, { status: 'in_review' }),
      task(mine.id, { status: 'done', completedAt: new Date(), dueDate: addDays(day, -3) }), // cerrada: no cuenta
      task(hidden.id, { dueDate: addDays(day, -1) }),
      task(archived.id, { dueDate: addDays(day, -1) }),
    ]);
    assert.deepEqual((await dashboard('developer')).operations.myTasks, { linked: true, open: 5, overdue: 1, dueSoon: 2, inReview: 1 });
  });

  it('licencias: no canceladas, por el estado que ve el producto hoy', async () => {
    const before = (await dashboard('finance')).operations.licenses;

    const code = `dash${unique()}`;
    const product = (await api('post', '/products').send({ code, name: 'NexDash' })).body.data;
    created.products.push(product.id);
    const manifest = {
      manifestVersion: 1, productCode: code, productName: 'NexDash', productVersion: '1.0.0', trialDays: 14,
      features: [{ key: 'core', name: 'Núcleo' }], limits: [], plans: { basic: { name: 'Básico', features: ['core'], limits: {} } }, usageMetrics: [],
    };
    assert.equal((await api('post', `/products/${product.id}/manifests`).send({ manifest })).status, 201);
    const price = (await api('post', `/products/${product.id}/prices`).send({ planCode: 'basic', billingCycle: 'monthly', currencyCode: 'COP', subtotal: '100000', taxAmount: '0', categoryId: incomeCategory.id })).body.data;
    const res = await api('post', '/installations').send({ productId: product.id, name: `Dash ${unique()}`, baseUrl: 'https://dash.cliente.co', tenancy: 'multi', environment: 'production' });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const installation = await ProductInstallation.findByPk(res.body.data.installation.id, { include: [{ model: Product, as: 'product' }] });
    const refs = ['t1', 't2', 't3', 't4', 't5', 't6'];
    await integration.heartbeat(installation, { productVersion: '1.0.0', environment: 'production', tenants: refs.map((tenantRef) => ({ tenantRef })) });
    const tenants = await ProductTenant.findAll({ where: { installationId: installation.id } });
    const tenantId = (ref) => tenants.find((t) => t.tenantRef === ref).id;
    const activate = async (ref, body) => {
      const client = await newClient();
      const r = await api('post', '/licenses').send({ tenantId: tenantId(ref), clientId: client.id, ...body });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      return r.body.data;
    };

    await activate('t1', { mode: 'trial', planCode: 'basic' }); // prueba en curso
    const expired = await activate('t2', { mode: 'trial', planCode: 'basic' });
    await License.update({ startsOn: addDays(day, -20), trialEndsOn: addDays(day, -1) }, { where: { id: expired.id } }); // prueba vencida → suspendida
    await activate('t3', { mode: 'paid', priceId: price.id, startDate: day }); // activa
    const graceOk = await activate('t4', { mode: 'paid', priceId: price.id, startDate: day });
    await License.update({ status: 'past_due', graceUntil: addDays(day, 3) }, { where: { id: graceOk.id } }); // pago vencido en gracia
    const graceOver = await activate('t5', { mode: 'paid', priceId: price.id, startDate: day });
    await License.update({ status: 'past_due', graceUntil: addDays(day, -1) }, { where: { id: graceOver.id } }); // gracia vencida → suspendida
    const cancelled = await activate('t6', { mode: 'trial', planCode: 'basic' });
    assert.equal((await api('post', `/licenses/${cancelled.id}/cancel`).send({ reason: 'Prueba', date: day })).status, 200); // no cuenta

    const after = (await dashboard('finance')).operations.licenses;
    assert.equal(after.total - before.total, 5);
    assert.deepEqual(
      Object.fromEntries(Object.keys(after.byStatus).map((k) => [k, after.byStatus[k] - before.byStatus[k]])),
      { trial: 1, active: 1, past_due: 1, suspended: 2 }
    );
  });
});

describe('Dashboard: indicadores financieros', () => {
  it('compara el mes en curso con los mismos días del mes anterior', () => {
    assert.deepEqual(periods('2026-11-20'), { current: { from: '2026-11-01', to: '2026-11-20' }, previous: { from: '2026-10-01', to: '2026-10-20' } });
    assert.deepEqual(periods('2026-03-31').previous, { from: '2026-02-01', to: '2026-02-28' });
    assert.deepEqual(periods('2026-01-15').previous, { from: '2025-12-01', to: '2025-12-15' });
  });

  it('coincide con Finanzas y Contratos: facturado, causado, utilidad, flujo, saldos y MRR', async () => {
    const { finance, recurring } = await dashboard('finance');
    const month = (await api('get', `/finance/summary?dateFrom=${finance.period.from}&dateTo=${finance.period.to}`, 'finance')).body.data;
    assert.equal(finance.baseCurrency, month.baseCurrency);
    assert.equal(finance.invoiced.current, month.invoiced.subtotal);
    assert.equal(finance.incurred.current, month.incurred.subtotal);
    assert.equal(finance.profit.current, month.profit);
    assert.equal(finance.received.current, month.received);
    assert.equal(finance.paid.current, month.paid);
    assert.equal(finance.netCashFlow.current, month.netCashFlow);
    assert.deepEqual(finance.receivables, month.receivables);
    assert.deepEqual(finance.payables, month.payables);
    assert.equal(finance.cash.byCurrency.length, month.accounts.totalsByCurrency.length);
    assert.ok(finance.operatingCosts.infrastructureMonthly, 'Finanzas tiene infrastructure.financial');
    const mrr = (await api('get', '/contracts/mrr', 'finance')).body.data;
    assert.equal(recurring.mrr, mrr.total.mrr);
    assert.deepEqual(recurring.missingRates, mrr.missingRates);
  });

  it('separa el costo operativo en proyectos y gastos generales, y compara con el mes anterior', async () => {
    const before = (await dashboard('admin')).finance;
    const vendor = await Vendor.create({ companyId: nexoon.id, name: `Proveedor ${unique()}` });
    created.vendors.push(vendor.id);
    const project = await newProject({ status: 'development' });
    const client = await newClient();
    const doc = (extra) => ({
      companyId: nexoon.id, code: `T${unique()}`.slice(0, 20), categoryId: expenseCategory.id, concept: 'Prueba dashboard', issueDate: day, dueDate: addDays(day, 30),
      currencyCode: 'COP', amountPaid: '0.00', exchangeRate: '1.000000', status: 'issued', ...extra,
    });
    const payables = await Payable.bulkCreate([
      doc({ vendorId: vendor.id, projectId: project.id, subtotal: '100000.00', taxAmount: '19000.00', total: '119000.00', totalBase: '119000.00' }),
      doc({ vendorId: vendor.id, subtotal: '50000.00', taxAmount: '0.00', total: '50000.00', totalBase: '50000.00' }),
    ]);
    created.payables.push(...payables.map((p) => p.id));
    const previousDay = before.previousPeriod.from;
    const receivable = await Receivable.create(doc({
      clientId: client.id, categoryId: incomeCategory.id, issueDate: previousDay, dueDate: addDays(previousDay, 30),
      subtotal: '200000.00', taxAmount: '38000.00', total: '238000.00', totalBase: '238000.00',
    }));
    created.receivables.push(receivable.id);

    const after = (await dashboard('admin')).finance;
    const delta = (path) => subtractDecimal(path(after), path(before));
    assert.equal(delta((f) => f.incurred.current), '150000.00');
    assert.equal(delta((f) => f.operatingCosts.projects), '100000.00');
    assert.equal(delta((f) => f.operatingCosts.general), '50000.00');
    assert.equal(delta((f) => f.operatingCosts.total), '150000.00');
    assert.equal(delta((f) => f.invoiced.previous), '200000.00');
    // Fase 32: lo facturado o causado sin pagar no mueve la utilidad.
    assert.equal(delta((f) => f.profit.previous), '0.00');
    assert.equal(delta((f) => f.profit.current), '0.00');

    // El cliente paga la cuenta del mes anterior ese día y Nexoon paga hoy la del proyecto.
    await payInFull(receivable, previousDay);
    await payInFull(payables[0], day);
    const paid = (await dashboard('admin')).finance;
    const paidDelta = (path) => subtractDecimal(path(paid), path(before));
    assert.equal(paidDelta((f) => f.collected.previous), '200000.00'); // sin IVA
    assert.equal(paidDelta((f) => f.profit.previous), '200000.00');
    assert.equal(paidDelta((f) => f.spent.current), '100000.00'); // sin IVA
    assert.equal(paidDelta((f) => f.profit.current), '-100000.00');
    // Margen = utilidad / lo cobrado, o null si no se cobró nada.
    for (const key of ['current', 'previous']) {
      const expected = compareDecimal(paid.collected[key], '0') > 0 ? divideDecimal(paid.profit[key], paid.collected[key], { resultScale: 4 }) : null;
      assert.equal(paid.margin[key], expected, key);
    }
  });
});

describe('Dashboard: tendencias', () => {
  const trends = async (who, query = '') => {
    const res = await api('get', `/dashboard/trends${query}`, who);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.data;
  };

  it('rango de meses: del 1 del mes de hace (n − 1) meses hasta hoy; valida 3 a 24', async () => {
    assert.deepEqual(rangeOf('2026-11-20', 12), { from: '2025-12-01', to: '2026-11-20' });
    assert.deepEqual(rangeOf('2026-02-10', 3), { from: '2025-12-01', to: '2026-02-10' });
    for (const months of [2, 25, 'x']) assert.equal((await api('get', `/dashboard/trends?months=${months}`)).status, 422, String(months));
    const data = await trends('admin', '?months=3');
    assert.equal(data.months, 3);
    assert.equal(data.cashflow.length, 3);
    assert.equal((await trends('admin')).cashflow.length, 12);
  });

  it('series solo con dashboard.financial; rentabilidad por proyecto además con projects.financial', async () => {
    for (const who of ['project_manager', 'developer', 'sales']) {
      assert.deepEqual(Object.keys(await trends(who)), ['months', 'period'], who);
    }
    for (const who of ['admin', 'finance']) {
      assert.deepEqual(Object.keys(await trends(who)), ['months', 'period', 'baseCurrency', 'cashflow', 'recurringRevenue', 'expensesByCategory', 'projectProfitability'], who);
    }
    assert.equal((await api('get', '/dashboard/trends', 'nodash')).status, 403);
  });

  it('flujo mensual igual a Finanzas; facturado recurrente + otro = facturado', async () => {
    const service = await RecurringService.findOne({ where: { licenseId: { [Op.ne]: null } } });
    assert.ok(service, 'las licencias pagas de la prueba anterior crearon servicios recurrentes');
    const before = await trends('finance');
    const client = await newClient();
    const base = { companyId: nexoon.id, clientId: client.id, categoryId: incomeCategory.id, concept: 'Tendencias', issueDate: day, dueDate: addDays(day, 30), currencyCode: 'COP', amountPaid: '0.00', exchangeRate: '1.000000', status: 'issued', taxAmount: '0.00' };
    const docs = await Receivable.bulkCreate([
      { ...base, code: `R${unique()}`, subtotal: '70000.00', total: '70000.00', totalBase: '70000.00', recurringServiceId: service.id, periodStart: '2001-01-01', periodEnd: '2001-01-31' }, // período ficticio: solo cuenta la fecha de emisión
      { ...base, code: `R${unique()}`, subtotal: '30000.00', total: '30000.00', totalBase: '30000.00' },
    ]);
    created.receivables.push(...docs.map((d) => d.id));

    const data = await trends('finance');
    const months = (await api('get', `/finance/summary?dateFrom=${data.period.from}&dateTo=${data.period.to}`, 'finance')).body.data.months;
    assert.deepEqual(data.cashflow, months);
    data.recurringRevenue.forEach((r, i) => {
      assert.equal(r.month, data.cashflow[i].month);
      assert.equal(r.total, data.cashflow[i].invoiced, r.month);
    });
    const last = (d) => d.recurringRevenue[d.recurringRevenue.length - 1];
    assert.equal(subtractDecimal(last(data).recurring, last(before).recurring), '70000.00');
    assert.equal(subtractDecimal(last(data).other, last(before).other), '30000.00');
  });

  it('gastos por categoría del período, de mayor a menor, con su participación', async () => {
    const before = (await trends('finance')).expensesByCategory;
    const vendor = await Vendor.create({ companyId: nexoon.id, name: `Proveedor ${unique()}` });
    created.vendors.push(vendor.id);
    const payable = await Payable.create({
      companyId: nexoon.id, code: `P${unique()}`, vendorId: vendor.id, categoryId: expenseCategory.id, concept: 'Gasto', issueDate: day, dueDate: day,
      currencyCode: 'COP', subtotal: '45000.00', taxAmount: '0.00', total: '45000.00', totalBase: '45000.00', amountPaid: '0.00', exchangeRate: '1.000000', status: 'issued',
    });
    created.payables.push(payable.id);
    const after = (await trends('finance')).expensesByCategory;
    assert.equal(subtractDecimal(after.total, before.total), '45000.00');
    const amountOf = (data) => data.categories.find((c) => c.categoryId === expenseCategory.id)?.amount ?? '0.00';
    assert.equal(subtractDecimal(amountOf(after), amountOf(before)), '45000.00');
    for (let i = 1; i < after.categories.length; i++) assert.ok(compareDecimal(after.categories[i - 1].amount, after.categories[i].amount) >= 0, 'orden');
    const mine = after.categories.find((c) => c.categoryId === expenseCategory.id);
    assert.equal(mine.share, divideDecimal(mine.amount, after.total, { resultScale: 4 }));
  });

  it('rentabilidad por proyecto igual a la ficha del proyecto; cuenta los que tienen pérdida', async () => {
    const vendor = await Vendor.create({ companyId: nexoon.id, name: `Proveedor ${unique()}` });
    created.vendors.push(vendor.id);
    const client = await newClient();
    const winner = await newProject({ status: 'production' });
    const loser = await newProject({ status: 'development' });
    const doc = { companyId: nexoon.id, concept: 'Proyecto', issueDate: day, dueDate: addDays(day, 30), currencyCode: 'COP', amountPaid: '0.00', exchangeRate: '1.000000', status: 'issued', taxAmount: '0.00' };
    const rec = await Receivable.create({ ...doc, code: `R${unique()}`, clientId: client.id, categoryId: incomeCategory.id, projectId: winner.id, subtotal: '90000000.00', total: '90000000.00', totalBase: '90000000.00' });
    created.receivables.push(rec.id);
    const pays = await Payable.bulkCreate([
      { ...doc, code: `P${unique()}`, vendorId: vendor.id, categoryId: expenseCategory.id, projectId: winner.id, subtotal: '30000000.00', total: '30000000.00', totalBase: '30000000.00' },
      { ...doc, code: `P${unique()}`, vendorId: vendor.id, categoryId: expenseCategory.id, projectId: loser.id, subtotal: '80000000.00', total: '80000000.00', totalBase: '80000000.00' },
    ]);
    created.payables.push(...pays.map((p) => p.id));
    // Fase 32: cuenta lo cobrado y lo pagado.
    await payInFull(rec, day);
    await Promise.all(pays.map((p) => payInFull(p, day)));

    const { projectProfitability: data } = await trends('finance');
    assert.ok(data.projects.length <= 10);
    const ids = data.projects.map((p) => p.id);
    assert.ok(ids.includes(winner.id) && ids.includes(loser.id), 'los de más movimiento');
    for (const p of data.projects) {
      const card = (await api('get', `/finance/projects/${p.id}/summary`, 'finance')).body.data;
      assert.equal(p.invoiced, card.invoiced.subtotal, p.code);
      assert.equal(p.collected, card.collected, p.code);
      assert.equal(p.totalCosts, card.totalCosts, p.code);
      assert.equal(p.margin, card.margin, p.code);
      assert.equal(p.marginRatio, card.marginRatio, p.code);
    }
    for (let i = 1; i < data.projects.length; i++) assert.ok(compareDecimal(data.projects[i - 1].margin, data.projects[i].margin) >= 0, 'de mayor a menor margen');
    const lost = data.projects.find((p) => p.id === loser.id);
    assert.deepEqual([lost.margin, lost.marginRatio], ['-80000000.00', null]);
    assert.ok(data.withLoss >= 1 && data.withLoss <= data.withActivity);
  });
});

describe('Dashboard: paneles y alertas', () => {
  it('cada rol recibe los paneles de los módulos que puede ver; la actividad de la empresa solo con audit.read', async () => {
    const expected = {
      admin: ['upcomingDeliveries', 'pendingPayments', 'renewals', 'recentActivity'],
      finance: ['upcomingDeliveries', 'pendingPayments', 'renewals', 'recentActivity'],
      project_manager: ['upcomingDeliveries', 'renewals', 'recentActivity'],
      developer: ['upcomingDeliveries', 'renewals', 'recentActivity'],
      sales: ['upcomingDeliveries', 'renewals', 'recentActivity'],
    };
    for (const [who, keys] of Object.entries(expected)) {
      const data = await dashboard(who);
      assert.deepEqual(Object.keys(data.panels), keys, who);
      assert.equal(data.panels.recentActivity.scope, who === 'admin' ? 'company' : 'own', who);
      assert.ok(Array.isArray(data.alerts), who);
    }
  });

  it('próximas entregas: hitos pendientes vencidos o de los próximos 14 días, en proyectos visibles', async () => {
    const dev = await Employee.findOne({ where: { userId: users.developer.id } });
    const mine = await newProject({ status: 'development' });
    const hidden = await newProject({ status: 'development' });
    await ProjectMember.create({ companyId: nexoon.id, projectId: mine.id, employeeId: dev.id, joinedAt: '2026-01-01' });
    const before = (await dashboard('developer')).panels.upcomingDeliveries;
    const milestone = (projectId, dueDate, extra = {}) => ({ companyId: nexoon.id, projectId, title: `Hito ${unique()}`, dueDate, ...extra });
    const created2 = await ProjectMilestone.bulkCreate([
      milestone(mine.id, addDays(day, -2)), // vencido
      milestone(mine.id, addDays(day, 14)), // último día del panel
      milestone(mine.id, addDays(day, 15)), // fuera
      milestone(mine.id, addDays(day, 1), { status: 'delivered', deliveredAt: day }), // entregado
      milestone(hidden.id, addDays(day, 1)), // proyecto ajeno
    ]);
    created.milestones.push(...created2.map((m) => m.id));

    const after = (await dashboard('developer')).panels.upcomingDeliveries;
    assert.equal(after.days, 14);
    assert.equal(after.total - before.total, 2);
    assert.equal(after.overdue - before.overdue, 1);
    const overdue = after.items.find((i) => i.id === created2[0].id);
    assert.deepEqual([overdue.isOverdue, overdue.daysLeft, overdue.project.id], [true, -2, mine.id]);
    for (let i = 1; i < after.items.length; i++) assert.ok(after.items[i - 1].dueDate <= after.items[i].dueDate, 'por fecha');
    assert.ok(!after.items.some((i) => i.id === created2[4].id), 'sin proyectos ajenos');
  });

  it('pagos pendientes: cuentas abiertas vencidas o que vencen en 7 días, con saldo en moneda base', async () => {
    const before = (await dashboard('finance')).panels.pendingPayments;
    const client = await newClient();
    const doc = { companyId: nexoon.id, clientId: client.id, categoryId: incomeCategory.id, concept: 'Pendiente', issueDate: addDays(day, -30), currencyCode: 'COP', exchangeRate: '1.000000', status: 'issued', taxAmount: '0.00', subtotal: '10000.00', total: '10000.00', totalBase: '10000.00', amountPaid: '0.00' };
    const docs = await Receivable.bulkCreate([
      { ...doc, code: `R${unique()}`, dueDate: addDays(day, -1) },
      { ...doc, code: `R${unique()}`, dueDate: addDays(day, 7), status: 'partially_paid', amountPaid: '4000.00' },
      { ...doc, code: `R${unique()}`, dueDate: addDays(day, 8) }, // fuera
    ]);
    created.receivables.push(...docs.map((d) => d.id));

    const after = (await dashboard('finance')).panels.pendingPayments;
    assert.equal(after.days, 7);
    assert.equal(after.receivables.documents - before.receivables.documents, 2);
    assert.equal(subtractDecimal(after.receivables.balanceBase, before.receivables.balanceBase), '16000.00');
    const partial = after.receivables.items.find((i) => i.id === docs[1].id);
    if (partial) assert.deepEqual([partial.balance, partial.daysLeft, partial.party.name], ['6000.00', 7, client.name]);
    assert.ok(!after.receivables.items.some((i) => i.id === docs[2].id));
  });

  it('renovaciones: fin de prueba de licencias solo con licenses.read; ordenadas por fecha', async () => {
    const trial = await License.findOne({ where: { productId: created.products, status: 'trial' }, order: [['trialEndsOn', 'DESC']] });
    await License.update({ trialEndsOn: addDays(day, 2) }, { where: { id: trial.id } });
    const sales = (await dashboard('sales')).panels.renewals;
    const item = sales.items.find((i) => i.id === trial.id);
    assert.ok(item, 'aparece el fin de la prueba');
    assert.deepEqual([item.kind, item.event, item.daysLeft], ['license_trial', 'trial_ends', 2]);
    assert.ok(sales.urgent >= 1);
    for (let i = 1; i < sales.items.length; i++) assert.ok(sales.items[i - 1].date <= sales.items[i].date, 'por fecha');
    const pm = (await dashboard('project_manager')).panels.renewals;
    assert.ok(!pm.items.some((i) => i.kind === 'license_trial'), 'sin licenses.read no ve pruebas');
    assert.ok(pm.items.every((i) => i.contractPrice === undefined), 'sin infrastructure.financial no ve precios');
  });

  it('actividad reciente: la propia sin audit.read, de la empresa con audit.read; sin valores', async () => {
    const mineLog = await AuditLog.create({ companyId: nexoon.id, userId: users.developer.id, action: 'dashboard.test', entityType: 'dashboard_test', entityId: unique(), newValues: { secreto: 'x' } });
    const otherLog = await AuditLog.create({ companyId: nexoon.id, userId: users.admin.id, action: 'dashboard.test', entityType: 'dashboard_test', entityId: unique() });
    const dev = (await dashboard('developer')).panels.recentActivity;
    assert.ok(dev.items.some((i) => i.id === mineLog.id));
    assert.ok(!dev.items.some((i) => i.id === otherLog.id));
    assert.ok(dev.items.every((i) => i.user?.id === users.developer.id));
    const admin = (await dashboard('admin')).panels.recentActivity;
    assert.deepEqual(admin.items.slice(0, 2).map((i) => i.id), [otherLog.id, mineLog.id]);
    assert.equal(admin.items[1].user.fullName, users.developer.fullName);
    assert.ok(admin.items.every((i) => !('newValues' in i) && !('oldValues' in i)));
    await AuditLog.destroy({ where: { entityType: 'dashboard_test' } });
  });

  it('alertas: coinciden con las secciones, sin ceros, por gravedad; cada rol solo las suyas', async () => {
    const installation = await ProductInstallation.findOne({ where: { productId: created.products } });
    await ProductInstallation.update({ lastHeartbeatAt: new Date(Date.now() - 3 * 3600 * 1000) }, { where: { id: installation.id } });

    const data = await dashboard('admin');
    const alert = (key) => data.alerts.find((a) => a.key === key);
    assert.ok(data.alerts.every((a) => a.count > 0));
    const order = { danger: 0, warning: 1, info: 2 };
    for (let i = 1; i < data.alerts.length; i++) assert.ok(order[data.alerts[i - 1].severity] <= order[data.alerts[i].severity], 'por gravedad');
    assert.deepEqual(
      [alert('receivables_overdue').count, alert('receivables_overdue').amount],
      [data.finance.receivables.overdueDocuments, data.finance.receivables.overdue]
    );
    assert.equal(alert('licenses_suspended').count, data.operations.licenses.byStatus.suspended);
    assert.ok(alert('installations_offline').count >= 1);

    const allowedByRole = {
      developer: ['deliveries_overdue', 'tasks_overdue', 'renewals_soon'],
      project_manager: ['deliveries_overdue', 'tasks_overdue', 'renewals_soon', 'installations_offline', 'missing_exchange_rates'],
    };
    for (const [who, allowed] of Object.entries(allowedByRole)) {
      const keys = (await dashboard(who)).alerts.map((a) => a.key);
      assert.ok(keys.every((k) => allowed.includes(k)), `${who}: ${keys}`);
    }
    assert.ok((await dashboard('developer')).alerts.some((a) => a.key === 'tasks_overdue'), 'el desarrollador tiene tareas vencidas de una prueba anterior');
  });
});

describe('Dashboard: extremo a extremo por rol', () => {
  /** Todas las claves de un objeto, a cualquier profundidad. */
  const keysOf = (value, found = new Set()) => {
    if (Array.isArray(value)) value.forEach((v) => keysOf(v, found));
    else if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) {
        found.add(k);
        keysOf(v, found);
      }
    }
    return found;
  };
  // Claves que solo existen con cifras financieras de la empresa (dashboard.financial).
  const FINANCIAL_KEYS = ['invoiced', 'incurred', 'profit', 'received', 'paid', 'netCashFlow', 'cash', 'operatingCosts', 'balance', 'balanceBase', 'amount', 'pendingPayments', 'cashflow', 'recurringRevenue', 'expensesByCategory'];

  it('recorre /dashboard y /dashboard/trends completos de cada rol y no hay importes que sus permisos no permitan', async () => {
    for (const who of ['admin', 'finance', 'project_manager', 'developer', 'sales']) {
      const me = await api('get', '/auth/me', who);
      const permissions = new Set(me.body.data.permissions);
      const has = (key) => permissions.has(key);
      const [overview, trends] = await Promise.all([dashboard(who), api('get', '/dashboard/trends', who).then((r) => r.body.data)]);
      const keys = keysOf({ overview, trends });

      for (const key of FINANCIAL_KEYS) assert.equal(keys.has(key), has('dashboard.financial'), `${who}: ${key}`);
      assert.equal(keys.has('projectProfitability'), has('dashboard.financial') && has('projects.financial'), `${who}: projectProfitability`);
      assert.equal(keys.has('mrr'), has('dashboard.financial') || has('contracts.read'), `${who}: mrr`);
      if (!has('infrastructure.financial')) assert.ok(!keys.has('contractPrice'), `${who}: precios de infraestructura`);
      assert.ok(!keys.has('oldValues') && !keys.has('newValues'), `${who}: valores de auditoría`);

      // Cada sección y panel presente corresponde a un permiso que el rol tiene.
      const sectionPermission = { projects: 'projects.read', clients: 'clients.read', myTasks: 'tasks.read', licenses: 'licenses.read' };
      for (const [section, key] of Object.entries(sectionPermission)) assert.equal(section in overview.operations, has(key), `${who}: ${section}`);
      assert.equal('upcomingDeliveries' in overview.panels, has('projects.read'), `${who}: entregas`);
      assert.equal('renewals' in overview.panels, ['contracts.read', 'infrastructure.read', 'licenses.read'].some(has), `${who}: renovaciones`);
      if (overview.panels.renewals) {
        const kinds = new Set(overview.panels.renewals.items.map((i) => i.kind));
        if (!has('contracts.read')) assert.ok(!kinds.has('contract'), `${who}: renovaciones de contratos`);
        if (!has('licenses.read')) assert.ok(!kinds.has('license_trial'), `${who}: pruebas de licencias`);
        if (!has('infrastructure.read')) assert.ok(!['server', 'domain', 'service'].some((k) => kinds.has(k)), `${who}: infraestructura`);
      }
      assert.equal(overview.panels.recentActivity.scope, has('audit.read') ? 'company' : 'own', `${who}: actividad`);
      if (!has('audit.read')) assert.ok(overview.panels.recentActivity.items.every((i) => i.user?.id === users[who].id), `${who}: solo su actividad`);
    }
  });

  it('los permisos se leen en cada petición: dar o quitar dashboard.financial cambia la respuesta sin volver a iniciar sesión', async () => {
    const role = await Role.create({ companyId: nexoon.id, slug: `tablero_${unique()}`, name: `Tablero ${unique()}`, isSystem: false });
    created.roles.push(role.id);
    const permissions = await Permission.findAll({ where: { key: ['dashboard.read', 'projects.read', 'dashboard.financial'] } });
    const financial = permissions.find((p) => p.key === 'dashboard.financial');
    await RolePermission.bulkCreate(permissions.filter((p) => p !== financial).map((p) => ({ roleId: role.id, permissionId: p.id })));
    await loginAs(role.slug, 'custom');

    let data = await dashboard('custom');
    assert.deepEqual([Object.keys(data.operations), 'finance' in data, Object.keys(data.panels)], [['projects'], false, ['upcomingDeliveries', 'recentActivity']]);

    await RolePermission.create({ roleId: role.id, permissionId: financial.id });
    data = await dashboard('custom');
    assert.ok('finance' in data && 'recurring' in data && 'pendingPayments' in data.panels, 'con el permiso nuevo, en la siguiente petición');
    assert.ok(Array.isArray((await api('get', '/dashboard/trends', 'custom')).body.data.cashflow));

    await RolePermission.destroy({ where: { roleId: role.id, permissionId: financial.id } });
    data = await dashboard('custom');
    assert.ok(!('finance' in data) && !('pendingPayments' in data.panels), 'sin el permiso, desaparece de inmediato');
    assert.equal((await api('get', '/dashboard/trends', 'custom')).body.data.cashflow, undefined);
    await RolePermission.destroy({ where: { roleId: role.id } });
  });

  it('el mes anterior y las tendencias no repiten saldos: el resumen de Finanzas sigue completo', async () => {
    const summary = (await api('get', '/finance/summary', 'finance')).body.data;
    for (const key of ['withholdings', 'receivables', 'payables', 'accounts']) assert.ok(key in summary, key);
    const data = await dashboard('finance');
    assert.deepEqual([data.finance.receivables, data.finance.payables], [summary.receivables, summary.payables]);
  });
});
