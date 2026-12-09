'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const {
  sequelize, Company, CompanySequence, CompanyCurrency, Category, Client, Vendor, Project, Receivable, Payable, Payment, PaymentAllocation,
  FinancialAccount, PaymentMethod, AuditLog, Role, Permission, RolePermission, UserRole, Server, ServerProject, Employee, TimeEntry, Task,
} = require('../src/api/models');
const { addDecimal, subtractDecimal } = require('../src/utils/decimal');
const { todayIn, addDays, startOfDayIn } = require('../src/utils/dates');
const { defaultFrom } = require('../src/services/report.service');
const { createTestUser, removeTestUsers } = require('./helpers/users');
const { sellProject, removeSales } = require('./helpers/sales');
const ExcelJS = require('exceljs');
const { LIMITS: exportLimits } = require('../src/services/report-export.service');

const trackedUsers = [];
const tokens = {};
const created = { clients: [], vendors: [], projects: [], categories: [], accounts: [], servers: [], employees: [], roles: [] };
let nexoon;
let today;
let income;
let expense;
let method;
let cop;
let originalCurrencies = [];

const unique = () => randomUUID().slice(0, 6);

async function loginAs(roleSlug, key) {
  const entry = await createTestUser({ role: roleSlug });
  trackedUsers.push(entry);
  const res = await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password });
  tokens[key] = res.body.data.accessToken;
}

const api = (verb, path, who = 'finance') => request(app)[verb](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);

async function report(key, query = '', who = 'finance') {
  const res = await api('get', `/reports/${key}${query}`, who);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.data;
}

async function newClient() {
  const client = await Client.create({ companyId: nexoon.id, type: 'company', name: `Cliente ${unique()}`, status: 'client' });
  created.clients.push(client.id);
  return client;
}

async function newVendor() {
  const vendor = await Vendor.create({ companyId: nexoon.id, name: `Proveedor ${unique()}` });
  created.vendors.push(vendor.id);
  return vendor;
}

/** Fase 32: con `buyerId`, ese cliente compró el proyecto (se registra la venta). */
async function newProject(buyerId) {
  const project = await Project.create({ companyId: nexoon.id, code: `R-${unique()}`, name: 'Proyecto reportes', category: 'other', currencyCode: 'COP' });
  created.projects.push(project.id);
  if (buyerId) await sellProject(project, buyerId);
  return project;
}

/** Cuenta emitida por la API (las mismas reglas que usa la empresa). */
async function issued(kind, body) {
  const res = await api('post', `/${kind}`).send({ concept: 'Reporte', ...body });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const out = await api('post', `/${kind}/${res.body.data.id}/issue`).send({});
  assert.equal(out.status, 200, JSON.stringify(out.body));
  return out.body.data;
}

async function confirmedPayment(body) {
  const draft = await api('post', '/payments').send({ financialAccountId: cop.id, paymentMethodId: method.id, ...body });
  assert.equal(draft.status, 201, JSON.stringify(draft.body));
  const res = await api('post', `/payments/${draft.body.data.id}/confirm`).send({});
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.data;
}

const summaryOf = async (from, to) => (await api('get', `/finance/summary?dateFrom=${from}&dateTo=${to}`)).body.data;
const sumColumn = (rows, key) => rows.reduce((acc, r) => addDecimal(acc, r[key]), '0.00');

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  today = todayIn(nexoon.timezone);
  originalCurrencies = await CompanyCurrency.findAll({ where: { companyId: nexoon.id }, raw: true });
  income = await Category.findOne({ where: { companyId: nexoon.id, type: 'income', isActive: true, parentId: null } });
  expense = await Category.findOne({ where: { companyId: nexoon.id, type: 'expense', isActive: true, parentId: null } });
  method = await PaymentMethod.findOne({ where: { companyId: nexoon.id, isActive: true } });
  cop = await FinancialAccount.create({ companyId: nexoon.id, name: `Reportes ${unique()}`, type: 'bank', currencyCode: 'COP', openingBalance: '1000000', openingDate: addDays(today, -400) });
  created.accounts.push(cop.id);
  for (const role of ['finance', 'superadmin', 'admin', 'project_manager', 'developer', 'sales']) await loginAs(role, role);
  // Un rol propio con reports.financial pero sin projects.financial ni infrastructure.financial.
  const role = await Role.create({ companyId: nexoon.id, slug: `solo_reportes_${unique()}`, name: `Solo reportes ${unique()}`, isSystem: false });
  created.roles.push(role.id);
  const permissions = await Permission.findAll({ where: { key: ['reports.financial'] } });
  await RolePermission.bulkCreate(permissions.map((p) => ({ roleId: role.id, permissionId: p.id })));
  await loginAs(role.slug, 'onlyReports');
  // Reportes operativos y equipo, pero sin projects.read_all (y sin participar en proyectos).
  const scoped = await Role.create({ companyId: nexoon.id, slug: `equipo_sin_alcance_${unique()}`, name: `Equipo sin alcance ${unique()}`, isSystem: false });
  created.roles.push(scoped.id);
  const scopedPermissions = await Permission.findAll({ where: { key: ['reports.read', 'team.read'] } });
  await RolePermission.bulkCreate(scopedPermissions.map((p) => ({ roleId: scoped.id, permissionId: p.id })));
  await loginAs(scoped.slug, 'teamNoScope');
});

after(async () => {
  const payments = await Payment.findAll({ where: { financialAccountId: created.accounts }, attributes: ['id'] });
  const paymentIds = payments.map((p) => p.id);
  await PaymentAllocation.destroy({ where: { paymentId: paymentIds } });
  await Payment.destroy({ where: { id: paymentIds, kind: 'reversal' } });
  await Payment.destroy({ where: { id: paymentIds } });
  await Receivable.destroy({ where: { clientId: created.clients } });
  await Payable.destroy({ where: { vendorId: created.vendors } });
  await Task.destroy({ where: { projectId: created.projects } });
  await TimeEntry.destroy({ where: { projectId: created.projects } });
  await ServerProject.destroy({ where: { serverId: created.servers } });
  await Server.destroy({ where: { id: created.servers } });
  await Employee.destroy({ where: { id: created.employees } });
  await FinancialAccount.destroy({ where: { id: created.accounts } });
  await removeSales({ projectId: created.projects });
  await Project.destroy({ where: { id: created.projects } });
  await Client.destroy({ where: { id: created.clients }, force: true });
  await Vendor.destroy({ where: { id: created.vendors }, force: true });
  await Category.destroy({ where: { id: created.categories } });
  await CompanySequence.destroy({ where: { companyId: nexoon.id } });
  await CompanyCurrency.destroy({ where: { companyId: nexoon.id } });
  await CompanyCurrency.bulkCreate(originalCurrencies);
  await AuditLog.destroy({ where: { companyId: nexoon.id, entityType: ['receivable', 'payable', 'payment', 'financial_account', 'report'] } });
  await removeTestUsers(trackedUsers);
  await UserRole.destroy({ where: { roleId: created.roles } });
  await RolePermission.destroy({ where: { roleId: created.roles } });
  await Role.destroy({ where: { id: created.roles } });
  await sequelize.close();
});

describe('Reportes: acceso y catálogo', () => {
  it('exige sesión; sin permisos de reportes 403; la lista solo trae lo que el rol puede abrir', async () => {
    assert.equal((await request(app).get('/api/v1/reports')).status, 401);
    assert.equal((await api('get', '/reports', 'developer')).status, 403);
    assert.deepEqual((await api('get', '/reports', 'project_manager')).body.data.map((r) => r.key), ['productivity']);
    const keys = (await api('get', '/reports')).body.data.map((r) => r.key);
    assert.deepEqual(keys, ['income', 'expenses', 'cashflow', 'receivables-aging', 'payables-aging', 'project-profitability', 'client-profitability', 'infrastructure-costs', 'recurring-services', 'productivity']);
    const incomeEntry = (await api('get', '/reports', 'superadmin')).body.data.find((r) => r.key === 'income');
    assert.deepEqual(incomeEntry.groupBy.options.map((o) => o.value), ['month', 'category', 'client', 'project']);
  });

  it('un reporte financiero exige reports.financial; uno que no existe es 404', async () => {
    assert.equal((await api('get', '/reports/income', 'project_manager')).status, 403);
    assert.equal((await api('get', '/reports/no-existe')).status, 404);
    assert.equal((await api('get', '/reports/NO_VALIDO')).status, 422);
  });
});

describe('Reportes: filtros', () => {
  it('por defecto: 12 meses hasta hoy agrupados por mes', async () => {
    const data = await report('income');
    assert.deepEqual(data.appliedFilters, { dateFrom: defaultFrom(today), dateTo: today, groupBy: 'month' });
    assert.equal(data.rows.length, 12);
    assert.equal(data.rows.at(-1).group, today.slice(0, 7));
    assert.equal(data.baseCurrency, 'COP');
  });

  it('rechaza fechas inválidas, períodos invertidos o de más de dos años, filtros y agrupaciones que el reporte no admite', async () => {
    const field = async (query, key = 'income') => {
      const res = await api('get', `/reports/${key}${query}`);
      assert.equal(res.status, 422, `${key}${query}`);
      return res.body.error.details.map((d) => d.field);
    };
    assert.deepEqual(await field('?dateFrom=2026-13-01'), ['dateFrom']);
    assert.deepEqual(await field(`?dateFrom=${today}&dateTo=${addDays(today, -1)}`), ['dateFrom']);
    assert.deepEqual(await field(`?dateFrom=${addDays(today, -800)}&dateTo=${today}`), ['dateFrom']);
    assert.deepEqual(await field(`?vendorId=${randomUUID()}`), ['vendorId']);
    assert.deepEqual(await field('?groupBy=vendor'), ['groupBy']);
    assert.deepEqual(await field(`?clientId=${randomUUID()}`, 'cashflow'), ['clientId']);
    assert.deepEqual(await field('?clientId=abc'), ['clientId']);
  });
});

describe('Reportes: ingresos y gastos', () => {
  it('ingresos por mes = resumen financiero (facturado y recibido); las demás agrupaciones suman lo mismo', async () => {
    const client = await newClient();
    const doc = await issued('receivables', { clientId: client.id, categoryId: income.id, subtotal: '800000', taxAmount: '152000' });
    await confirmedPayment({ direction: 'incoming', clientId: client.id, amount: '500000', allocations: [{ documentId: doc.id, amount: '500000' }] });

    const data = await report('income');
    const { dateFrom, dateTo } = data.appliedFilters;
    const summary = await summaryOf(dateFrom, dateTo);
    data.rows.forEach((row, i) => {
      assert.equal(row.group, summary.months[i].month);
      assert.equal(row.amount, summary.months[i].invoiced, row.group);
      assert.equal(row.money, summary.months[i].received, row.group);
    });
    assert.deepEqual([data.totals.amount, data.totals.tax, data.totals.total, data.totals.money], [summary.invoiced.subtotal, summary.invoiced.tax, summary.invoiced.total, summary.received]);
    assert.equal(data.totals.documents, summary.invoiced.documents);

    for (const groupBy of ['client', 'category', 'project']) {
      const grouped = await report('income', `?groupBy=${groupBy}`);
      assert.equal(sumColumn(grouped.rows, 'amount'), data.totals.amount, groupBy);
      assert.equal(grouped.totals.documents, data.totals.documents, groupBy);
    }
    // Por cliente el dinero sale de los pagos: el mismo total del resumen.
    assert.equal((await report('income', '?groupBy=client')).totals.money, summary.received);
  });

  it('filtros por cliente, proyecto y categoría (con subcategorías); con proyecto cuenta solo lo aplicado; anular un pago lo descuenta', async () => {
    const client = await newClient();
    const project = await newProject(client.id);
    const child = await Category.create({ companyId: nexoon.id, type: 'income', parentId: income.id, name: `Sub ${unique()}` });
    created.categories.push(child.id);
    const withProject = await issued('receivables', { clientId: client.id, projectId: project.id, categoryId: child.id, subtotal: '1000000', taxAmount: '190000' });
    await issued('receivables', { clientId: client.id, categoryId: income.id, subtotal: '500000', taxAmount: '0' });
    // 1.500.000: 1.190.000 aplicados a la cuenta del proyecto y 310.000 de saldo a favor.
    const payment = await confirmedPayment({ direction: 'incoming', clientId: client.id, amount: '1500000', allocations: [{ documentId: withProject.id, amount: '1190000' }] });

    const byClient = await report('income', `?clientId=${client.id}`);
    assert.deepEqual([byClient.totals.documents, byClient.totals.amount, byClient.totals.money], [2, '1500000.00', '1500000.00']);
    const byProject = await report('income', `?projectId=${project.id}`);
    assert.deepEqual([byProject.totals.documents, byProject.totals.amount, byProject.totals.money], [1, '1000000.00', '1190000.00']);
    assert.match(byProject.notes[1], /aplicado/);
    assert.equal((await report('income', `?clientId=${client.id}&categoryId=${income.id}`)).totals.documents, 2, 'la categoría incluye sus subcategorías');
    assert.equal((await report('income', `?clientId=${client.id}&categoryId=${child.id}`)).totals.documents, 1);

    const grouped = await report('income', `?clientId=${client.id}&groupBy=project`);
    const row = (label) => grouped.rows.find((r) => r.group === label);
    assert.deepEqual([row(`${project.code} · ${project.name}`).amount, row(`${project.code} · ${project.name}`).money], ['1000000.00', '1190000.00']);
    assert.deepEqual([row('Sin proyecto').amount, row('Sin proyecto').money], ['500000.00', '0.00']);
    const byCategory = await report('income', `?clientId=${client.id}&groupBy=category`);
    assert.ok(byCategory.rows.some((r) => r.group === `${income.name} › ${child.name}`), 'la subcategoría muestra su categoría padre');

    const voided = await api('post', `/payments/${payment.id}/void`, 'superadmin').send({ reason: 'Prueba de reportes' });
    assert.equal(voided.status, 200, JSON.stringify(voided.body));
    assert.equal((await report('income', `?clientId=${client.id}`)).totals.money, '0.00', 'el reverso resta en la fecha de la anulación');
    assert.equal((await report('income', `?projectId=${project.id}`)).totals.money, '0.00', 'lo aplicado de un pago anulado ya no cuenta');
  });

  it('gastos = resumen financiero; por proveedor y por proyecto, con la nota de los servidores', async () => {
    const vendor = await newVendor();
    const project = await newProject();
    const doc = await issued('payables', { vendorId: vendor.id, projectId: project.id, categoryId: expense.id, subtotal: '300000', taxAmount: '57000', dueDate: addDays(today, 10) });
    await confirmedPayment({ direction: 'outgoing', vendorId: vendor.id, amount: '357000', allocations: [{ documentId: doc.id, amount: '357000' }] });

    const data = await report('expenses');
    const summary = await summaryOf(data.appliedFilters.dateFrom, data.appliedFilters.dateTo);
    assert.deepEqual([data.totals.amount, data.totals.money], [summary.incurred.subtotal, summary.paid]);
    data.rows.forEach((row, i) => assert.equal(row.amount, summary.months[i].incurred, row.group));

    const byVendor = await report('expenses', `?vendorId=${vendor.id}`);
    assert.deepEqual([byVendor.totals.amount, byVendor.totals.tax, byVendor.totals.money], ['300000.00', '57000.00', '357000.00']);
    const byProject = await report('expenses', '?groupBy=project');
    assert.equal(sumColumn(byProject.rows, 'amount'), data.totals.amount);
    assert.ok(byProject.notes.some((n) => /servidores/.test(n)));
    assert.equal(byProject.columns[0].label, 'Proyecto');
  });
});

describe('Reportes: flujo de caja', () => {
  it('por mes = resumen financiero, con el acumulado', async () => {
    const data = await report('cashflow');
    const summary = await summaryOf(data.appliedFilters.dateFrom, data.appliedFilters.dateTo);
    let cumulative = '0.00';
    data.rows.forEach((row, i) => {
      assert.deepEqual([row.received, row.paid, row.netCashFlow], [summary.months[i].received, summary.months[i].paid, summary.months[i].netCashFlow], row.group);
      cumulative = addDecimal(cumulative, row.netCashFlow);
      assert.equal(row.cumulative, cumulative, row.group);
    });
    assert.equal(data.totals.netCashFlow, summary.netCashFlow);
  });

  it('por cuenta: saldo inicial + entradas − salidas = saldo final, igual al saldo de Finanzas; sin total si hay varias monedas', async () => {
    const data = await report('cashflow', '?groupBy=account');
    for (const row of data.rows) {
      assert.equal(subtractDecimal(addDecimal(row.opening, row.inflows), row.outflows), row.closing, row.group);
    }
    const mine = data.rows.find((r) => r.id === cop.id);
    assert.equal(mine.opening, '1000000.00', 'abierta antes del período: su saldo al iniciar');
    const balances = (await api('get', `/financial-accounts/balances?date=${data.appliedFilters.dateTo}`)).body.data;
    assert.equal(mine.closing, balances.accounts.find((a) => a.id === cop.id).balance);
    assert.equal(data.columns.find((c) => c.key === 'closing').currencyKey, 'currencyCode');
    const currencies = new Set(data.rows.map((r) => r.currencyCode));
    assert.equal(data.totals === null, currencies.size > 1);
  });
});

describe('Reportes: cartera por edades', () => {
  /** Cuentas por cobrar de un cliente nuevo que vencieron hace `ago` días (negativo = aún no vencen). */
  async function agingFixture() {
    const client = await newClient();
    const docs = {};
    for (const [key, ago] of [['future', -5], ['today', 0], ['d1', 1], ['d30', 30], ['d31', 31], ['d75', 75], ['d120', 120]]) {
      const due = addDays(today, -ago);
      docs[key] = await issued('receivables', { clientId: client.id, categoryId: income.id, subtotal: '100000', taxAmount: '0', issueDate: ago > 0 ? addDays(due, -10) : today, dueDate: due });
    }
    // Abono de 40.000 a la más vieja: queda en 60.000.
    await confirmedPayment({ direction: 'incoming', clientId: client.id, amount: '40000', allocations: [{ documentId: docs.d120.id, amount: '40000' }] });
    return { client, docs };
  }

  it('por cliente: saldo en cada tramo según los días de vencida (hoy y 30 días son límites)', async () => {
    const { client } = await agingFixture();
    const data = await report('receivables-aging', `?clientId=${client.id}`);
    assert.deepEqual(data.appliedFilters, { clientId: client.id, groupBy: 'client' });
    assert.equal(data.rows.length, 1);
    const [row] = data.rows;
    assert.deepEqual(
      [row.group, row.documents, row.current, row.d1_30, row.d31_60, row.d61_90, row.d90_plus, row.total],
      [client.name, 7, '200000.00', '200000.00', '100000.00', '100000.00', '60000.00', '660000.00']
    );
    assert.deepEqual(data.columns.map((c) => c.key), ['group', 'documents', 'current', 'd1_30', 'd31_60', 'd61_90', 'd90_plus', 'total']);
  });

  it('por cuenta: orden por vencimiento, días de vencida, tramo y saldo en su moneda', async () => {
    const { client, docs } = await agingFixture();
    const data = await report('receivables-aging', `?clientId=${client.id}&groupBy=document`);
    assert.deepEqual(data.rows.map((r) => r.id), [docs.d120.id, docs.d75.id, docs.d31.id, docs.d30.id, docs.d1.id, docs.today.id, docs.future.id]);
    const byId = new Map(data.rows.map((r) => [r.id, r]));
    assert.deepEqual([byId.get(docs.d30.id).daysOverdue, byId.get(docs.d30.id).bucket], [30, '1–30 días']);
    assert.deepEqual([byId.get(docs.d31.id).daysOverdue, byId.get(docs.d31.id).bucket], [31, '31–60 días']);
    assert.deepEqual([byId.get(docs.future.id).daysOverdue, byId.get(docs.future.id).bucket], [0, 'Al día']);
    assert.deepEqual([byId.get(docs.d120.id).balance, byId.get(docs.d120.id).currencyCode], ['60000.00', 'COP']);
    assert.equal(data.totals.balanceBase, '660000.00');
  });

  it('sin filtros: saldo total y vencido iguales al pendiente del resumen financiero; también por pagar', async () => {
    await agingFixture();
    const vendor = await newVendor();
    await issued('payables', { vendorId: vendor.id, categoryId: expense.id, subtotal: '250000', taxAmount: '0', issueDate: addDays(today, -50), dueDate: addDays(today, -40) });

    const summary = await summaryOf(today.slice(0, 7) + '-01', today);
    for (const [key, side] of [['receivables-aging', 'receivables'], ['payables-aging', 'payables']]) {
      const { totals } = await report(key);
      assert.equal(totals.total, summary[side].balance, key);
      assert.equal(subtractDecimal(totals.total, totals.current), summary[side].overdue, key);
      assert.equal(totals.documents, summary[side].documents, key);
    }
    const byVendor = await report('payables-aging', `?vendorId=${vendor.id}`);
    assert.deepEqual([byVendor.rows[0].d31_60, byVendor.rows[0].total], ['250000.00', '250000.00']);
  });

  it('el corte es hoy: no admite fechas; la agrupación debe ser la del reporte', async () => {
    assert.equal((await api('get', `/reports/receivables-aging?dateTo=${today}`)).status, 422);
    assert.equal((await api('get', '/reports/receivables-aging?groupBy=vendor')).status, 422);
    assert.equal((await api('get', `/reports/payables-aging?clientId=${randomUUID()}`)).status, 422);
  });
});

describe('Reportes: rentabilidad, infraestructura y recurrentes', () => {
  /** Proyecto con facturación, costo directo, parte de un servidor (50 %) y horas, más una factura vieja fuera del período. */
  async function profitFixture() {
    const client = await newClient();
    const vendor = await newVendor();
    const project = await Project.create({ companyId: nexoon.id, code: `R-${unique()}`, name: 'Rentable', category: 'other', currencyCode: 'COP' });
    created.projects.push(project.id);
    await sellProject(project, client.id);
    const server = await Server.create({ companyId: nexoon.id, name: `VPS ${unique()}`, kind: 'vps' });
    created.servers.push(server.id);
    await ServerProject.create({ companyId: nexoon.id, serverId: server.id, projectId: project.id, allocationPct: '50.00', validFrom: addDays(today, -60) });
    const employee = await Employee.create({ companyId: nexoon.id, fullName: `Colaborador ${unique()}`, position: 'Dev', employmentType: 'employee', hireDate: '2025-01-01' });
    created.employees.push(employee.id);

    const withProject = await issued('receivables', { clientId: client.id, projectId: project.id, categoryId: income.id, subtotal: '1000000', taxAmount: '190000' });
    const general = await issued('receivables', { clientId: client.id, categoryId: income.id, subtotal: '200000', taxAmount: '0' }); // sin proyecto
    await issued('receivables', { clientId: client.id, projectId: project.id, categoryId: income.id, subtotal: '300000', taxAmount: '0', issueDate: addDays(today, -400), dueDate: addDays(today, -390) }); // vieja y sin pagar
    const direct = await issued('payables', { vendorId: vendor.id, projectId: project.id, categoryId: expense.id, subtotal: '150000', taxAmount: '0', dueDate: addDays(today, 5) });
    const hosting = await issued('payables', { vendorId: vendor.id, serverId: server.id, categoryId: expense.id, subtotal: '200000', taxAmount: '0', dueDate: addDays(today, 5) });
    // Fase 32: la utilidad cuenta lo cobrado y lo pagado (hoy).
    await confirmedPayment({ direction: 'incoming', clientId: client.id, amount: '1390000', allocations: [{ documentId: withProject.id, amount: '1190000' }, { documentId: general.id, amount: '200000' }] });
    await confirmedPayment({ direction: 'outgoing', vendorId: vendor.id, amount: '350000', allocations: [{ documentId: direct.id, amount: '150000' }, { documentId: hosting.id, amount: '200000' }] });
    await TimeEntry.create({ companyId: nexoon.id, employeeId: employee.id, projectId: project.id, workDate: today, minutes: 120, billable: true, hourlyCost: '50000', costAmount: '100000' });
    return { client, project, server };
  }

  it('la rentabilidad exige además projects.financial; la de infraestructura, infrastructure.financial', async () => {
    const keys = (await api('get', '/reports')).body.data.map((r) => r.key);
    assert.deepEqual(keys.slice(5, 9), ['project-profitability', 'client-profitability', 'infrastructure-costs', 'recurring-services']);
    const only = (await api('get', '/reports', 'onlyReports')).body.data.map((r) => r.key);
    assert.ok(!only.includes('project-profitability') && !only.includes('infrastructure-costs') && only.includes('recurring-services'), only.join());
    assert.equal((await api('get', '/reports/project-profitability', 'onlyReports')).status, 403);
    assert.equal((await api('get', '/reports/infrastructure-costs', 'onlyReports')).status, 403);
  });

  it('por proyecto: con todo el historial es la ficha del proyecto; con un período, cada cifra por su fecha', async () => {
    const { project } = await profitFixture();
    const card = (await api('get', `/finance/projects/${project.id}/summary`)).body.data;
    const all = (await report('project-profitability', `?projectId=${project.id}&dateFrom=${addDays(today, -700)}`)).rows[0];
    assert.deepEqual(
      [all.invoiced, all.collected, all.totalCosts, all.margin, all.marginRatio],
      [card.invoiced.subtotal, card.collected, card.totalCosts, card.margin, card.marginRatio]
    );

    const recent = await report('project-profitability', `?projectId=${project.id}&dateFrom=${addDays(today, -30)}`);
    const row = recent.rows[0];
    assert.deepEqual(
      [row.invoiced, row.collected, row.direct, row.servers, row.labor, row.totalCosts, row.margin, row.marginRatio],
      ['1000000.00', '1000000.00', '150000.00', '100000.00', '100000.00', '350000.00', '650000.00', '0.6500']
    );
    assert.equal(row.status, 'Idea');
    assert.equal(recent.columns.find((c) => c.key === 'marginRatio').type, 'percent');
    assert.equal(recent.totals.marginRatio, '0.6500', 'el margen total se recalcula sobre los totales');
  });

  it('por cliente: lo cobrado al cliente frente a los costos de sus proyectos; cuadra con los otros reportes', async () => {
    const { client } = await profitFixture();
    const query = `?dateFrom=${addDays(today, -30)}`;
    const mine = (await report('client-profitability', `${query}&clientId=${client.id}`)).rows[0];
    // Cobrado sin IVA: 1.190.000 × 1.000.000/1.190.000 + 200.000.
    assert.deepEqual([mine.projects, mine.invoiced, mine.collected, mine.totalCosts, mine.margin], [1, '1200000.00', '1200000.00', '350000.00', '850000.00']);

    const [byClient, byProject, incomeReport] = await Promise.all([
      report('client-profitability', query),
      report('project-profitability', query),
      report('income', `${query}&groupBy=client`),
    ]);
    assert.equal(byClient.totals.totalCosts, byProject.totals.totalCosts, 'los costos de todos los proyectos, sin repetir');
    assert.equal(byClient.totals.invoiced, incomeReport.totals.amount, 'lo facturado es el de ingresos');
    assert.equal(byClient.totals.collected, (await summaryOf(addDays(today, -30), today)).collected, 'lo cobrado es el del resumen');
  });

  it('infraestructura: por servidor igual al resumen de costos; por proyecto reparte el mismo total', async () => {
    const { server, project } = await profitFixture();
    const query = `?dateFrom=${addDays(today, -30)}&dateTo=${today}`;
    const costs = (await api('get', `/infrastructure/costs${query}`)).body.data;
    const byServer = await report('infrastructure-costs', query);
    assert.deepEqual([byServer.totals.real, byServer.totals.allocated, byServer.totals.general], [costs.totals.real, costs.totals.allocatedToProjects, costs.totals.general]);
    const mine = byServer.rows.find((r) => r.id === server.id);
    assert.deepEqual([mine.real, mine.allocated, mine.general], ['200000.00', '100000.00', '100000.00']);

    const byProject = await report('infrastructure-costs', `${query}&groupBy=project`);
    assert.equal(sumColumn(byProject.rows, 'amount'), costs.totals.real);
    assert.equal(byProject.rows.find((r) => r.id === project.id).amount, '100000.00');
    assert.ok(byProject.rows.some((r) => r.group === 'Sin asignar (costo general)'));
  });

  it('servicios recurrentes: el total es el MRR de Contratos; por cliente suma lo mismo', async () => {
    const mrr = (await api('get', '/contracts/mrr', 'superadmin')).body.data;
    const byService = await report('recurring-services');
    const byClient = await report('recurring-services', '?groupBy=client');
    assert.equal(byService.totals.mrrBase, mrr.total.mrr);
    assert.equal(byClient.totals.mrrBase, mrr.total.mrr);
    assert.equal(sumColumn(byClient.rows, 'mrrBase'), mrr.total.mrr);
    assert.deepEqual(byService.appliedFilters, { groupBy: 'service' });
    assert.equal((await api('get', `/reports/recurring-services?dateFrom=${today}`)).status, 422);
  });
});

describe('Reportes: productividad', () => {
  /** Proyecto con dos colaboradores: A con costo por hora y B sin él; horas y tareas dentro y fuera del período. */
  async function productivityFixture() {
    const project = await newProject();
    const [a, b] = await Employee.bulkCreate([
      { companyId: nexoon.id, fullName: `Ana ${unique()}`, position: 'Dev', employmentType: 'employee', hireDate: '2024-01-01', hourlyCost: '50000' },
      { companyId: nexoon.id, fullName: `Beto ${unique()}`, position: 'Dev', employmentType: 'freelance', hireDate: '2024-01-01' },
    ]);
    created.employees.push(a.id, b.id);
    const entry = (employee, extra) => ({ companyId: nexoon.id, employeeId: employee.id, projectId: project.id, workDate: today, billable: true, ...extra });
    await TimeEntry.bulkCreate([
      entry(a, { minutes: 120, hourlyCost: '50000', costAmount: '100000' }),
      entry(a, { minutes: 60, billable: false, hourlyCost: '50000', costAmount: '50000' }),
      entry(b, { minutes: 90 }),
      entry(a, { minutes: 60, workDate: addDays(today, -400), hourlyCost: '50000', costAmount: '50000' }), // fuera del período
    ]);
    const task = (extra) => ({ companyId: nexoon.id, projectId: project.id, title: `Tarea ${unique()}`, priority: 'medium', position: 1, ...extra });
    await Task.bulkCreate([
      task({ assigneeEmployeeId: a.id, status: 'done', completedAt: new Date() }),
      task({ assigneeEmployeeId: a.id, status: 'done', completedAt: new Date(Date.now() - 400 * 86_400_000) }),
      task({ assigneeEmployeeId: b.id, status: 'pending' }),
    ]);
    return { project, a, b };
  }

  it('exige reports.read y team.read: Comercial no la ve; Finanzas y Project Manager sí', async () => {
    assert.equal((await api('get', '/reports', 'finance')).body.data.at(-1).key, 'productivity');
    assert.ok((await api('get', '/reports', 'project_manager')).body.data.some((r) => r.key === 'productivity'));
    assert.ok(!(await api('get', '/reports', 'sales')).body.data.some((r) => r.key === 'productivity'));
    assert.equal((await api('get', '/reports/productivity', 'sales')).status, 403);
  });

  it('por colaborador: horas facturables y no facturables, tareas completadas y costo (con team.costs)', async () => {
    const { project, a, b } = await productivityFixture();
    const data = await report('productivity', `?projectId=${project.id}`);
    const row = (employee) => data.rows.find((r) => r.id === employee.id);
    assert.deepEqual(
      [row(a).hours, row(a).billableHours, row(a).nonBillableHours, row(a).billableRatio, row(a).tasksCompleted, row(a).cost, row(a).hoursWithoutCost],
      ['3.00', '2.00', '1.00', '0.6667', 1, '150000.00', '0.00']
    );
    assert.deepEqual([row(b).hours, row(b).billableRatio, row(b).tasksCompleted, row(b).cost, row(b).hoursWithoutCost], ['1.50', '1.0000', 0, '0.00', '1.50']);
    assert.deepEqual([data.totals.hours, data.totals.entries, data.totals.cost, data.totals.tasksCompleted], ['4.50', 3, '150000.00', 1]);
    assert.deepEqual(data.rows.map((r) => r.id), [a.id, b.id], 'de más a menos horas');

    const pm = await report('productivity', `?projectId=${project.id}`, 'project_manager');
    assert.ok(!pm.columns.some((c) => c.key === 'cost') && pm.rows.every((r) => !('cost' in r)), 'sin team.costs no hay costos');
    assert.equal(pm.totals.hours, '4.50');
  });

  it('por proyecto y por mes; filtro por colaborador', async () => {
    const { project, a } = await productivityFixture();
    const byProject = await report('productivity', `?projectId=${project.id}&groupBy=project`);
    assert.deepEqual([byProject.rows.length, byProject.rows[0].group, byProject.rows[0].hours], [1, `${project.code} · ${project.name}`, '4.50']);
    const byMonth = await report('productivity', `?projectId=${project.id}&groupBy=month`);
    assert.equal(byMonth.rows.length, 12);
    assert.deepEqual([byMonth.rows.at(-1).group, byMonth.rows.at(-1).hours, byMonth.rows.at(-1).tasksCompleted], [today.slice(0, 7), '4.50', 1]);
    const onlyA = await report('productivity', `?projectId=${project.id}&employeeId=${a.id}`);
    assert.deepEqual(onlyA.rows.map((r) => r.id), [a.id]);
    assert.equal((await api('get', '/reports/productivity?employeeId=abc')).status, 422);
  });

  it('sin projects.read_all solo cuentan los proyectos en los que participa', async () => {
    const { project } = await productivityFixture();
    const data = await report('productivity', `?projectId=${project.id}`, 'teamNoScope');
    assert.deepEqual([data.rows.length, data.totals.hours], [0, '0.00']);
    assert.ok(data.notes.some((n) => /participas/.test(n)));
  });
});

describe('Reportes: exportación a Excel y PDF', () => {
  /** Descarga como binario. */
  const download = (path, who = 'finance') =>
    api('get', path, who)
      .buffer(true)
      .parse((res, done) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });

  it('exige reports.export además del permiso del reporte; el formato es xlsx o pdf', async () => {
    assert.equal((await api('get', '/reports/productivity/export?format=xlsx', 'project_manager')).status, 403, 'el PM ve el reporte pero no exporta');
    assert.equal((await api('get', '/reports/income/export?format=pdf', 'developer')).status, 403);
    assert.equal((await api('get', '/reports/income/export?format=csv')).status, 422);
    assert.equal((await api('get', '/reports/income/export')).status, 422);
    assert.equal((await api('get', `/reports/income/export?format=xlsx&vendorId=${randomUUID()}`)).status, 422, 'los filtros se validan igual');
    assert.equal((await api('get', '/reports/no-existe/export?format=xlsx')).status, 404);
  });

  it('Excel: mismas columnas, filas y totales que el reporte en pantalla, como números con formato de moneda', async () => {
    const json = await report('income', '?groupBy=client');
    const res = await download('/reports/income/export?format=xlsx&groupBy=client');
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /spreadsheetml/);
    assert.equal(res.headers['content-disposition'], `attachment; filename="nexcore-income-${today}.xlsx"`);
    assert.equal(res.headers['cache-control'], 'no-store');

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(res.body);
    const sheet = workbook.worksheets[0];
    assert.equal(sheet.getCell('A1').value, 'Ingresos');
    let headRow = null;
    sheet.eachRow((row, n) => {
      if (!headRow && row.getCell(1).value === 'Cliente') headRow = n;
    });
    assert.ok(headRow, 'fila de encabezados');
    assert.deepEqual(sheet.getRow(headRow).values.slice(1), json.columns.map((c) => c.label));
    const totalsRow = sheet.getRow(headRow + json.rows.length + 1);
    assert.equal(totalsRow.getCell(1).value, 'Total');
    const amountColumn = json.columns.findIndex((c) => c.key === 'amount') + 1;
    assert.equal(totalsRow.getCell(amountColumn).value, Number(json.totals.amount));
    assert.match(totalsRow.getCell(amountColumn).numFmt, /"COP" #,##0\.00/);
    assert.equal(sheet.getRow(headRow + 1).getCell(1).value, json.rows[0].group);
  });

  it('PDF: un documento válido; con muchas filas, varias páginas', async () => {
    const res = await download('/reports/income/export?format=pdf');
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-type'], 'application/pdf');
    assert.equal(res.body.subarray(0, 5).toString(), '%PDF-');
    assert.match(res.body.subarray(-8).toString(), /%%EOF/);
    const pages = (buffer) => (buffer.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
    assert.equal(pages(res.body), 1);

    // 45 cuentas no caben en una página: la tabla sigue en la siguiente con su encabezado.
    const client = await newClient();
    for (let i = 0; i < 45; i += 1) await issued('receivables', { clientId: client.id, categoryId: income.id, subtotal: '1000', taxAmount: '0' });
    const long = await download(`/reports/receivables-aging/export?format=pdf&groupBy=document&clientId=${client.id}`);
    assert.equal(long.status, 200);
    assert.ok(pages(long.body) >= 2, `páginas: ${pages(long.body)}`);
  });

  it('cada exportación queda en la auditoría; más filas que el límite es 422', async () => {
    await download(`/reports/cashflow/export?format=xlsx&groupBy=account`);
    const log = await AuditLog.findOne({ where: { companyId: nexoon.id, action: 'report.exported', entityId: 'cashflow' }, order: [['createdAt', 'DESC']] });
    assert.ok(log, 'registro de auditoría');
    assert.equal(log.entityType, 'report');
    assert.deepEqual([log.newValues.format, log.newValues.filters.groupBy], ['xlsx', 'account']);
    assert.equal(typeof log.newValues.rows, 'number');

    const before = exportLimits.maxRows;
    exportLimits.maxRows = 2;
    try {
      const res = await api('get', '/reports/income/export?format=pdf');
      assert.equal(res.status, 422);
      assert.match(res.body.error.details[0].message, /se pueden exportar hasta 2/);
    } finally {
      exportLimits.maxRows = before;
    }
  });
});

describe('Reportes: extremo a extremo por rol', () => {
  /** Permisos que exige cada reporte del catálogo (todos requeridos). */
  const REQUIRED = {
    income: ['reports.financial'],
    expenses: ['reports.financial'],
    cashflow: ['reports.financial'],
    // Fase 31: el detalle de los gastos personales es privado.
    'personal-expenses': ['reports.financial', 'finance.personal'],
    'receivables-aging': ['reports.financial'],
    'payables-aging': ['reports.financial'],
    'project-profitability': ['reports.financial', 'projects.financial'],
    'client-profitability': ['reports.financial', 'projects.financial'],
    'infrastructure-costs': ['reports.financial', 'infrastructure.financial'],
    'recurring-services': ['reports.financial'],
    productivity: ['reports.read', 'team.read'],
    'audit-log': ['audit.read'],
  };

  it('cada rol lista, abre y exporta exactamente lo que sus permisos permiten (según /auth/me)', async () => {
    for (const who of ['superadmin', 'admin', 'finance', 'project_manager', 'sales', 'developer', 'onlyReports', 'teamNoScope']) {
      const me = (await api('get', '/auth/me', who)).body.data;
      const permissions = new Set(me.permissions);
      const superadmin = me.roles.some((r) => (r.slug ?? r) === 'superadmin');
      const has = (key) => superadmin || permissions.has(key);
      const expected = Object.keys(REQUIRED).filter((key) => REQUIRED[key].every(has));

      const list = await api('get', '/reports', who);
      if (!has('reports.read') && !has('reports.financial')) {
        assert.equal(list.status, 403, who);
        continue;
      }
      assert.deepEqual(list.body.data.map((r) => r.key), expected, who);

      for (const key of Object.keys(REQUIRED)) {
        const open = await api('get', `/reports/${key}`, who);
        assert.equal(open.status, expected.includes(key) ? 200 : 403, `${who} abre ${key}`);
        if (open.status === 200 && key === 'productivity') {
          assert.equal(open.body.data.columns.some((c) => c.key === 'cost'), has('team.costs'), `${who}: costo de las horas`);
        }
      }
      const exported = await api('get', `/reports/${expected[0] ?? 'income'}/export?format=xlsx`, who);
      assert.equal(exported.status, has('reports.export') && expected.length ? 200 : 403, `${who} exporta`);
    }
  });
});

describe('Reportes: listas para los filtros (GET /lookups/reports)', () => {
  it('cada rol recibe solo las listas que puede ver; sin permisos de reportes, 403', async () => {
    const keysOf = async (who) => Object.keys((await api('get', '/lookups/reports', who)).body.data);
    assert.equal((await api('get', '/lookups/reports', 'developer')).status, 403);
    assert.deepEqual(await keysOf('finance'), ['projects', 'clients', 'vendors', 'incomeCategories', 'expenseCategories', 'employees']);
    assert.deepEqual(await keysOf('project_manager'), ['projects', 'employees'], 'sin reports.financial no hay clientes ni categorías');
    assert.deepEqual(await keysOf('sales'), ['projects'], 'sin team.read no hay colaboradores');
    assert.deepEqual(await keysOf('onlyReports'), ['projects', 'clients', 'vendors', 'incomeCategories', 'expenseCategories']);
  });

  it('incluye archivados (para filtrar el historial), solo id y nombre; los proyectos respetan el alcance', async () => {
    const archived = await newClient();
    await archived.update({ archivedAt: new Date() });
    const project = await newProject();
    const data = (await api('get', '/lookups/reports')).body.data;
    const entry = data.clients.find((c) => c.id === archived.id);
    assert.deepEqual(Object.keys(entry).sort(), ['id', 'isArchived', 'name', 'tradeName']);
    assert.equal(entry.isArchived, true);
    assert.ok(data.projects.some((p) => p.id === project.id));
    assert.ok(data.employees.every((e) => Object.keys(e).sort().join() === 'fullName,id,isActive'));
    assert.ok(data.incomeCategories.length > 0 && data.expenseCategories.length > 0);

    const scoped = (await api('get', '/lookups/reports', 'teamNoScope')).body.data;
    assert.deepEqual(scoped.projects, [], 'sin projects.read_all ni participar, ningún proyecto');
  });
});

describe('Reportes: productividad y zona horaria', () => {
  it('una tarea cerrada a las 11:30 p. m. hora de la empresa cuenta hoy; a las 12:30 a. m. del día siguiente, no', async () => {
    const project = await newProject();
    const [employee] = await Employee.bulkCreate([{ companyId: nexoon.id, fullName: `Noche ${unique()}`, position: 'Dev', employmentType: 'employee', hireDate: '2024-01-01' }]);
    created.employees.push(employee.id);
    const midnight = startOfDayIn(today, nexoon.timezone).getTime();
    await Task.bulkCreate([
      { companyId: nexoon.id, projectId: project.id, title: 'Tarde', priority: 'medium', position: 1, status: 'done', assigneeEmployeeId: employee.id, completedAt: new Date(midnight + 23.5 * 3_600_000) },
      { companyId: nexoon.id, projectId: project.id, title: 'Mañana', priority: 'medium', position: 2, status: 'done', assigneeEmployeeId: employee.id, completedAt: new Date(midnight + 24.5 * 3_600_000) },
    ]);
    const data = await report('productivity', `?projectId=${project.id}&dateFrom=${today}&dateTo=${today}`);
    assert.equal(data.totals.tasksCompleted, 1);
  });
});
