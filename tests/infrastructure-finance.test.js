'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const {
  sequelize, Company, CompanySequence, Category, Client, Vendor, Project, Server, ServerProject, Domain, InfrastructureService, Payable,
  Receivable, AuditLog,
} = require('../src/api/models');
const { createTestUser, removeTestUsers } = require('./helpers/users');
const { sellProject, removeSales } = require('./helpers/sales');
const { payInFull, removePayments } = require('./helpers/payments');
const { Op } = require('sequelize');

const trackedUsers = [];
const tokens = {};
let nexoon;
let income;
let expense;

async function loginAs(roleSlug, key) {
  const entry = await createTestUser({ role: roleSlug });
  trackedUsers.push(entry);
  const res = await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password });
  tokens[key] = res.body.data.accessToken;
}

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  income = await Category.findOne({ where: { companyId: nexoon.id, type: 'income', isActive: true } });
  expense = await Category.findOne({ where: { companyId: nexoon.id, type: 'expense', isActive: true } });
  await loginAs('superadmin', 'owner');
  await loginAs('project_manager', 'pm'); // infraestructura solo lectura, sin precios
});

after(async () => {
  const companyId = nexoon.id;
  await removePayments();
  await Payable.destroy({ where: { companyId } });
  await Receivable.destroy({ where: { companyId } });
  await InfrastructureService.destroy({ where: { companyId } });
  await Domain.destroy({ where: { companyId } });
  await ServerProject.destroy({ where: { companyId } });
  await Server.destroy({ where: { companyId } });
  await removeSales({ companyId });
  await Project.destroy({ where: { companyId } });
  await Client.destroy({ where: { companyId }, force: true });
  await Vendor.destroy({ where: { companyId } });
  await CompanySequence.destroy({ where: { companyId } });
  await AuditLog.destroy({ where: { companyId } });
  await removeTestUsers(trackedUsers);
  await sequelize.close();
});

const api = (method, path, who = 'owner') =>
  request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);

const unique = () => randomUUID().slice(0, 8);

async function ok(res, status = 200) {
  assert.equal(res.status, status, JSON.stringify(res.body));
  return res.body.data;
}

const issuedPayable = async (data) =>
  ok(await api('post', '/payables').send({ categoryId: expense.id, concept: 'Factura del servidor', taxAmount: '0', issue: true, ...data }), 201);

describe('Infraestructura en Finanzas', () => {
  let vendor;
  let server;
  let projectA;
  let buyerA;
  let projectB;
  let baseline;

  before(async () => {
    baseline = await ok(await api('get', '/infrastructure/costs?dateFrom=2026-01-01&dateTo=2026-12-31'));
    vendor = await Vendor.create({ companyId: nexoon.id, name: `Hostinger ${unique()}` });
    const client = await Client.create({ companyId: nexoon.id, type: 'company', name: `Cliente ${unique()}`, status: 'client' });
    projectA = await Project.create({ companyId: nexoon.id, code: `A-${unique()}`, name: 'Proyecto A', category: 'other', currencyCode: 'COP' });
    await sellProject(projectA, client.id);
    buyerA = client.id;
    projectB = await Project.create({ companyId: nexoon.id, code: `B-${unique()}`, name: 'Proyecto B', category: 'other', currencyCode: 'COP' });
    server = await ok(
      await api('post', '/servers').send({
        name: `VPS ${unique()}`, kind: 'vps', vendorId: vendor.id, contractPrice: '360000', currencyCode: 'COP', billingCycle: 'quarterly', contractedOn: '2026-01-01',
      }),
      201
    );
    // Enero–junio: A 60 %, B 30 % (10 % general). Desde julio: 50 / 50.
    await ok(await api('put', `/servers/${server.id}/allocations`).send({ effectiveFrom: '2026-01-01', allocations: [{ projectId: projectA.id, allocationPct: '60' }, { projectId: projectB.id, allocationPct: '30' }] }));
    await ok(await api('put', `/servers/${server.id}/allocations`).send({ effectiveFrom: '2026-07-01', allocations: [{ projectId: projectA.id, allocationPct: '50' }, { projectId: projectB.id, allocationPct: '50' }] }));
  });

  it('registra cuentas por pagar del servidor, excluyentes con el proyecto', async () => {
    const doc = await issuedPayable({ vendorId: vendor.id, serverId: server.id, issueDate: '2026-03-10', subtotal: '100000', taxAmount: '19000' });
    assert.deepEqual(doc.server, { id: server.id, name: server.name, status: 'active' });
    assert.equal(doc.project, null);

    const both = await api('post', '/payables').send({ vendorId: vendor.id, categoryId: expense.id, concept: 'Doble', subtotal: '1', serverId: server.id, projectId: projectA.id });
    assert.equal(both.status, 422);
    assert.equal(both.body.error.details[0].field, 'serverId');

    const listed = await ok(await api('get', `/payables?serverId=${server.id}&limit=100`));
    assert.deepEqual(listed.map((p) => p.id), [doc.id]);

    // Servidor cancelado: la factura no puede ser posterior a la cancelación.
    const old = await Server.create({ companyId: nexoon.id, name: `Viejo ${unique()}`, kind: 'vps', status: 'cancelled', cancelledOn: '2026-05-31' });
    const late = await api('post', '/payables').send({ vendorId: vendor.id, categoryId: expense.id, concept: 'Tarde', subtotal: '1', serverId: old.id, issueDate: '2026-06-15' });
    assert.equal(late.status, 422);
    await issuedPayable({ vendorId: vendor.id, serverId: old.id, issueDate: '2026-05-20', subtotal: '1000' });

    const foreign = await api('post', '/payables').send({ vendorId: vendor.id, categoryId: expense.id, concept: 'Ajeno', subtotal: '1', serverId: randomUUID() });
    assert.equal(foreign.status, 422);
  });

  it('la rentabilidad del proyecto suma su parte del servidor según el reparto vigente en la fecha de cada factura', async () => {
    await issuedPayable({ vendorId: vendor.id, serverId: server.id, issueDate: '2026-08-05', subtotal: '200000', taxAmount: '38000' });
    const voided = await issuedPayable({ vendorId: vendor.id, serverId: server.id, issueDate: '2026-08-06', subtotal: '999999' });
    await ok(await api('post', `/payables/${voided.id}/void`).send({ reason: 'Se registró mal' }));
    await ok(await api('post', '/payables').send({ vendorId: vendor.id, categoryId: expense.id, concept: 'Borrador', subtotal: '777777', serverId: server.id, issueDate: '2026-08-07' }), 201);
    // Costo directo y lo facturado del proyecto A.
    await issuedPayable({ vendorId: vendor.id, projectId: projectA.id, issueDate: '2026-04-01', subtotal: '50000' });
    await ok(
      await api('post', '/receivables').send({
        clientId: buyerA, projectId: projectA.id, categoryId: income.id, concept: 'Desarrollo', subtotal: '500000', taxAmount: '0', issueDate: '2026-04-01', issue: true,
      }),
      201
    );

    // A: 100 000 × 60 % (marzo) + 200 000 × 50 % (agosto) = 160 000. B: 30 000 + 100 000 = 130 000.
    const a = await ok(await api('get', `/finance/projects/${projectA.id}/summary`));
    assert.equal(a.costs.subtotal, '50000.00');
    assert.equal(a.serverCosts.subtotal, '160000.00');
    assert.deepEqual(a.serverCosts.servers, [{ id: server.id, name: server.name, documents: 2, subtotal: '160000.00' }]);
    // Fase 32: sin pagos todavía, la utilidad es 0 (lo causado queda como referencia).
    assert.equal(a.totalCosts, '0.00');
    assert.equal(a.margin, '0.00');

    // Se paga todo: lo cobrado y lo pagado forman la utilidad (el servidor, con el reparto de la fecha de cada factura).
    const pending = [
      ...(await Payable.findAll({ where: { companyId: nexoon.id, status: 'issued', [Op.or]: [{ serverId: server.id }, { projectId: projectA.id }] } })),
      ...(await Receivable.findAll({ where: { companyId: nexoon.id, status: 'issued', projectId: projectA.id } })),
    ];
    for (const doc of pending) await payInFull(doc, '2026-11-20');
    const paidA = await ok(await api('get', `/finance/projects/${projectA.id}/summary`));
    assert.equal(paidA.collected, '500000.00');
    assert.deepEqual(paidA.paidCosts, { direct: '50000.00', servers: '160000.00' });
    assert.equal(paidA.totalCosts, '210000.00');
    assert.equal(paidA.margin, '290000.00');
    assert.equal(paidA.marginRatio, '0.5800');

    const b = await ok(await api('get', `/finance/projects/${projectB.id}/summary`));
    assert.equal(b.serverCosts.subtotal, '130000.00');
    assert.equal(b.paidCosts.servers, '130000.00');
    assert.equal(b.margin, '-130000.00');

    // Cambiar el reparto desde hoy no reescribe las facturas pasadas.
    await ok(await api('put', `/servers/${server.id}/allocations`).send({ effectiveFrom: '2026-11-01', allocations: [{ projectId: projectB.id, allocationPct: '100' }] }));
    const later = await ok(await api('get', `/finance/projects/${projectA.id}/summary`));
    assert.equal(later.serverCosts.subtotal, '160000.00');
    assert.equal(later.paidCosts.servers, '160000.00');
  });

  it('el resumen de costos compara lo real (con lo asignado y lo general) con lo contratado', async () => {
    await Domain.create({ companyId: nexoon.id, name: `costos-${unique()}.co`, contractPrice: '60000', currencyCode: 'COP', billingCycle: 'annual' });
    await InfrastructureService.create({ companyId: nexoon.id, name: 'Licencia', type: 'saas', contractPrice: '15', currencyCode: 'USD', billingCycle: 'monthly' });
    await InfrastructureService.create({ companyId: nexoon.id, name: 'Pago único', type: 'other', contractPrice: '5000', currencyCode: 'COP', billingCycle: 'other' });

    const data = await ok(await api('get', '/infrastructure/costs?dateFrom=2026-01-01&dateTo=2026-12-31'));
    const row = data.servers.find((s) => s.id === server.id);
    // Real: 100 000 (marzo, 90 % asignado) + 200 000 (agosto, 100 %). General: 10 000.
    assert.deepEqual(row.real, { documents: 2, subtotal: '300000.00', allocatedToProjects: '290000.00', general: '10000.00' });
    assert.deepEqual(row.contracted, { contractPrice: '360000.00', currencyCode: 'COP', billingCycle: 'quarterly', monthlyEstimate: '120000.00' });
    // El servidor cancelado sigue en el resumen porque tuvo costo en el período (todo general).
    const cancelled = data.servers.find((s) => s.status === 'cancelled' && s.real.subtotal === '1000.00');
    assert.equal(cancelled.real.general, '1000.00');

    const delta = (field) => Number(data.totals[field]) - Number(baseline.totals[field]);
    assert.equal(delta('real'), 301000);
    assert.equal(delta('allocatedToProjects'), 290000);
    assert.equal(delta('general'), 11000);

    const cop = (d) => d.contractedMonthly.find((c) => c.currencyCode === 'COP') ?? { servers: '0', domains: '0' };
    const usd = (d) => d.contractedMonthly.find((c) => c.currencyCode === 'USD') ?? { services: '0' };
    assert.equal(Number(cop(data).servers) - Number(cop(baseline).servers), 120000);
    assert.equal(Number(cop(data).domains) - Number(cop(baseline).domains), 5000);
    assert.equal(Number(usd(data).services) - Number(usd(baseline).services), 15);
    assert.equal(data.notEstimated.services - baseline.notEstimated.services, 1);

    // Sin infrastructure.financial: 403. Período inválido: 422.
    assert.equal((await api('get', '/infrastructure/costs', 'pm')).status, 403);
    assert.equal((await api('get', '/infrastructure/costs?dateFrom=2026-05-01&dateTo=2026-04-01')).status, 422);
  });
});
