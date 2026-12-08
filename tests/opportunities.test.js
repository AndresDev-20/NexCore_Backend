'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const { sequelize, Company, Client, Opportunity, AuditLog, CompanyCurrency } = require('../src/api/models');
const { todayIn, addDays } = require('../src/utils/dates');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const trackedUsers = [];
const tokens = {};
const users = {};
const otherCompanies = [];
let nexoon;
let today;
let originalCurrencies = [];

async function loginAs(roleSlug, key) {
  const entry = await createTestUser({ role: roleSlug });
  trackedUsers.push(entry);
  const res = await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password });
  tokens[key] = res.body.data.accessToken;
  users[key] = entry.user;
}

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  today = todayIn(nexoon.timezone);
  originalCurrencies = await CompanyCurrency.findAll({ where: { companyId: nexoon.id, currencyCode: ['USD', 'EUR'] }, raw: true });
  await loginAs('admin', 'admin'); // clients.* (incluye eliminar)
  await loginAs('sales', 'sales'); // leer, crear, editar y mover etapas
  await loginAs('finance', 'finance'); // solo leer
  await loginAs('developer', 'developer'); // sin acceso
});

after(async () => {
  const companyIds = [nexoon.id, ...otherCompanies.map((c) => c.id)];
  await Opportunity.destroy({ where: { companyId: companyIds } });
  // Deja USD/EUR como estaban (otras pruebas dependen de su estado).
  await CompanyCurrency.destroy({ where: { companyId: nexoon.id, currencyCode: ['USD', 'EUR'] } });
  if (originalCurrencies.length) await CompanyCurrency.bulkCreate(originalCurrencies);
  await Client.destroy({ where: { companyId: companyIds } });
  await AuditLog.destroy({ where: { companyId: nexoon.id } });
  await removeTestUsers(trackedUsers);
  await Company.destroy({ where: { id: otherCompanies.map((c) => c.id) } });
  await sequelize.close();
});

const api = (method, path, who = 'admin') =>
  request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);

async function newClient(extra = {}) {
  const res = await api('post', '/clients').send({ type: 'company', name: `Cliente ${randomUUID().slice(0, 6)}`, ...extra });
  return res.body.data;
}

async function newOpportunity(extra = {}, who = 'admin') {
  const clientId = extra.clientId ?? (await newClient()).id;
  return api('post', '/opportunities', who).send({ clientId, title: 'Desarrollo de plataforma', ...extra });
}

const stage = (id, body, who = 'admin') => api('post', `/opportunities/${id}/stage`, who).send(body);

/* ------------------------------------------------------------------ */

describe('Tarea 9.3 — crear oportunidades', () => {
  it('crea en etapa nueva con la moneda base, probabilidad sugerida y auditoría', async () => {
    const res = await newOpportunity({ estimatedAmount: '15000000', expectedCloseDate: addDays(today, 30) });

    assert.equal(res.status, 201);
    const opp = res.body.data;
    assert.equal(opp.stage, 'new');
    assert.equal(opp.isOpen, true);
    assert.equal(opp.currencyCode, 'COP');
    assert.equal(opp.probability, 10);
    assert.equal(opp.estimatedAmount, '15000000.00');
    assert.ok(opp.client.name.startsWith('Cliente'));
    assert.ok(await AuditLog.findOne({ where: { action: 'opportunity.created', entityId: opp.id } }));
  });

  it('acepta otra moneda activa y una etapa abierta con su probabilidad', async () => {
    await CompanyCurrency.upsert({ companyId: nexoon.id, currencyCode: 'USD', isActive: true });
    const res = await newOpportunity({ currencyCode: 'usd', estimatedAmount: 4500.5, stage: 'proposal' });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.currencyCode, 'USD');
    assert.equal(res.body.data.estimatedAmount, '4500.50');
    assert.equal(res.body.data.probability, 50);
  });

  it('rechaza moneda inactiva, etapa cerrada al crear y datos inválidos', async () => {
    await CompanyCurrency.upsert({ companyId: nexoon.id, currencyCode: 'EUR', isActive: false });
    const inactive = await newOpportunity({ currencyCode: 'EUR' });
    assert.equal(inactive.status, 422);
    assert.equal(inactive.body.error.details[0].field, 'currencyCode');

    for (const extra of [{ stage: 'won' }, { title: 'X' }, { estimatedAmount: '1.234,50' }, { estimatedAmount: '-5' }, { probability: 101 }, { expectedCloseDate: '30/11/2026' }]) {
      const res = await newOpportunity(extra);
      assert.equal(res.status, 422, `debería rechazar ${JSON.stringify(extra)}`);
    }
  });

  it('el cliente debe ser de la empresa y no estar archivado', async () => {
    const archived = await newClient();
    await api('post', `/clients/${archived.id}/archive`);
    assert.equal((await newOpportunity({ clientId: archived.id })).status, 409);

    const other = await Company.create({ name: 'Ajena', slug: `ajena-${randomUUID().slice(0, 8)}` });
    otherCompanies.push(other);
    const foreign = await Client.create({ companyId: other.id, type: 'company', name: 'Ajeno' });
    const res = await newOpportunity({ clientId: foreign.id });
    assert.equal(res.status, 422);
    assert.equal(res.body.error.details[0].field, 'clientId');
  });
});

describe('Tarea 9.3 — etapas, ganar y perder', () => {
  it('avanzar de etapa sugiere la probabilidad o respeta la indicada', async () => {
    const opp = (await newOpportunity()).body.data;

    const contacted = await stage(opp.id, { stage: 'contacted' });
    assert.equal(contacted.status, 200);
    assert.equal(contacted.body.data.probability, 20);

    const negotiation = await stage(opp.id, { stage: 'negotiation', probability: 60 });
    assert.equal(negotiation.body.data.probability, 60);
    assert.equal((await stage(opp.id, { stage: 'negotiation' })).status, 409, 'misma etapa');
    assert.ok(await AuditLog.findOne({ where: { action: 'opportunity.stage_changed', entityId: opp.id } }));
  });

  it('PATCH no cambia la etapa ni el cliente', async () => {
    const opp = (await newOpportunity()).body.data;
    assert.equal((await api('patch', `/opportunities/${opp.id}`).send({ stage: 'won' })).status, 422);
    assert.equal((await api('patch', `/opportunities/${opp.id}`).send({ clientId: randomUUID() })).status, 422);
  });

  it('ganar exige valor, fija 100 % y convierte al prospecto en cliente con la fecha de cierre', async () => {
    const client = await newClient();
    assert.equal(client.status, 'prospect');
    const opp = (await newOpportunity({ clientId: client.id })).body.data;

    const noAmount = await stage(opp.id, { stage: 'won' });
    assert.equal(noAmount.status, 422);
    assert.equal(noAmount.body.error.details[0].field, 'estimatedAmount');

    const closedAt = addDays(today, -2);
    const won = await stage(opp.id, { stage: 'won', estimatedAmount: '8000000', closedAt });
    assert.equal(won.status, 200);
    assert.equal(won.body.data.stage, 'won');
    assert.equal(won.body.data.probability, 100);
    assert.equal(won.body.data.closedAt, closedAt);
    assert.equal(won.body.data.estimatedAmount, '8000000.00');

    const updatedClient = (await api('get', `/clients/${client.id}`)).body.data;
    assert.equal(updatedClient.status, 'client');
    assert.equal(updatedClient.becameClientAt, closedAt);
    assert.ok(await AuditLog.findOne({ where: { action: 'opportunity.won', entityId: opp.id } }));
    assert.ok(await AuditLog.findOne({ where: { action: 'client.updated', entityId: client.id } }));
  });

  it('ganar reactiva a un cliente inactivo sin cambiar su fecha de conversión', async () => {
    const client = await newClient({ status: 'client' });
    await api('patch', `/clients/${client.id}`).send({ status: 'inactive' });
    const opp = (await newOpportunity({ clientId: client.id, estimatedAmount: '1000000' })).body.data;

    await stage(opp.id, { stage: 'won' });
    const after = (await api('get', `/clients/${client.id}`)).body.data;
    assert.equal(after.status, 'client');
    assert.equal(after.becameClientAt, client.becameClientAt);
  });

  it('no permite fecha de cierre futura ni probabilidad manual al cerrar', async () => {
    const opp = (await newOpportunity({ estimatedAmount: '500000' })).body.data;
    assert.equal((await stage(opp.id, { stage: 'won', closedAt: addDays(today, 1) })).status, 422);
    assert.equal((await stage(opp.id, { stage: 'won', probability: 90 })).status, 422);
  });

  it('perder exige motivo y fija 0 %; reabrir borra el cierre', async () => {
    const opp = (await newOpportunity()).body.data;

    assert.equal((await stage(opp.id, { stage: 'lost' })).status, 422);
    const lost = await stage(opp.id, { stage: 'lost', lostReason: 'Eligió un proveedor más barato' });
    assert.equal(lost.status, 200);
    assert.equal(lost.body.data.probability, 0);
    assert.equal(lost.body.data.closedAt, today);
    assert.equal(lost.body.data.isOpen, false);

    const reopened = await stage(opp.id, { stage: 'negotiation' });
    assert.equal(reopened.status, 200);
    assert.equal(reopened.body.data.closedAt, null);
    assert.equal(reopened.body.data.lostReason, null);
    assert.equal(reopened.body.data.probability, 75);
    assert.ok(await AuditLog.findOne({ where: { action: 'opportunity.reopened', entityId: opp.id } }));
  });

  it('cerrada: no se cambian valor, moneda ni probabilidad, pero sí el título', async () => {
    const opp = (await newOpportunity({ estimatedAmount: '2000000' })).body.data;
    await stage(opp.id, { stage: 'won' });

    const amount = await api('patch', `/opportunities/${opp.id}`).send({ estimatedAmount: '3000000' });
    assert.equal(amount.status, 409);
    assert.equal(amount.body.error.details[0].field, 'estimatedAmount');
    assert.equal((await api('patch', `/opportunities/${opp.id}`).send({ estimatedAmount: '2000000.00' })).status, 200, 'el mismo valor no es un cambio');
    assert.equal((await api('patch', `/opportunities/${opp.id}`).send({ title: 'Plataforma web v2' })).body.data.title, 'Plataforma web v2');
  });
});

describe('Tarea 9.3 — eliminar y archivar clientes', () => {
  it('no se archiva un cliente con oportunidades abiertas', async () => {
    const client = await newClient();
    const opp = (await newOpportunity({ clientId: client.id })).body.data;

    const blocked = await api('post', `/clients/${client.id}/archive`);
    assert.equal(blocked.status, 409);
    assert.match(blocked.body.error.message, /1 oportunidad abierta/);
    assert.equal((await api('get', `/clients/${client.id}`)).body.data.openOpportunities, 1);

    await stage(opp.id, { stage: 'lost', lostReason: 'Sin presupuesto' });
    assert.equal((await api('post', `/clients/${client.id}/archive`)).status, 200);
    assert.equal((await stage(opp.id, { stage: 'new' })).status, 409, 'cliente archivado: no se reabre');
  });

  it('se eliminan (con auditoría) salvo las ganadas', async () => {
    const lost = (await newOpportunity()).body.data;
    const res = await api('delete', `/opportunities/${lost.id}`);
    assert.equal(res.status, 204);
    assert.equal((await api('get', `/opportunities/${lost.id}`)).status, 404);
    const log = await AuditLog.findOne({ where: { action: 'opportunity.deleted', entityId: lost.id } });
    assert.equal(log.oldValues.title, 'Desarrollo de plataforma');

    const won = (await newOpportunity({ estimatedAmount: '100' })).body.data;
    await stage(won.id, { stage: 'won' });
    assert.equal((await api('delete', `/opportunities/${won.id}`)).status, 409);
  });
});

describe('Tarea 9.3 — listado y embudo', () => {
  it('filtra por cliente, estado y etapa', async () => {
    const client = await newClient();
    const a = (await newOpportunity({ clientId: client.id, title: 'Chatbot WhatsApp' })).body.data;
    const b = (await newOpportunity({ clientId: client.id, title: 'Automatización IA', estimatedAmount: '10' })).body.data;
    await stage(b.id, { stage: 'won' });

    const all = await api('get', `/opportunities?clientId=${client.id}`);
    assert.equal(all.body.meta.total, 2);
    const open = await api('get', `/opportunities?clientId=${client.id}&status=open`);
    assert.deepEqual(open.body.data.map((o) => o.id), [a.id]);
    const won = await api('get', `/opportunities?clientId=${client.id}&stage=won`);
    assert.deepEqual(won.body.data.map((o) => o.id), [b.id]);
    const search = await api('get', `/opportunities?clientId=${client.id}&search=chatbot`);
    assert.equal(search.body.data.length, 1);
  });

  it('filtra las cerradas por fecha de cierre', async () => {
    const client = await newClient();
    const old = (await newOpportunity({ clientId: client.id, estimatedAmount: '1' })).body.data;
    await stage(old.id, { stage: 'won', closedAt: addDays(today, -40) });
    const recent = (await newOpportunity({ clientId: client.id })).body.data;
    await stage(recent.id, { stage: 'lost', lostReason: 'Sin presupuesto' });

    const res = await api('get', `/opportunities?clientId=${client.id}&status=closed&closedFrom=${addDays(today, -7)}&closedTo=${today}`);
    assert.deepEqual(res.body.data.map((o) => o.id), [recent.id]);
  });

  it('el embudo cuenta por etapa y suma por moneda con valor ponderado, sin convertir', async () => {
    const client = await newClient();
    const q = `clientId=${client.id}`;
    await newOpportunity({ clientId: client.id, estimatedAmount: '1000000', stage: 'proposal' }); // 50 %
    await newOpportunity({ clientId: client.id, estimatedAmount: '3000000.50', stage: 'proposal', probability: 40 });
    await newOpportunity({ clientId: client.id, stage: 'proposal' }); // sin valor: cuenta, no suma
    await newOpportunity({ clientId: client.id, currencyCode: 'USD', estimatedAmount: '2000', stage: 'negotiation' }); // 75 %

    const res = await api('get', `/opportunities/pipeline?${q}`);
    assert.equal(res.status, 200);
    const proposal = res.body.data.stages.find((s) => s.stage === 'proposal');
    assert.equal(proposal.count, 3);
    assert.deepEqual(proposal.totals, [{ currencyCode: 'COP', amount: '4000000.50', weightedAmount: '1700000.20' }]);

    assert.equal(res.body.data.open.count, 4);
    assert.deepEqual(res.body.data.open.totals, [
      { currencyCode: 'COP', amount: '4000000.50', weightedAmount: '1700000.20' },
      { currencyCode: 'USD', amount: '2000.00', weightedAmount: '1500.00' },
    ]);
    assert.equal(res.body.data.stages.length, 6);
  });

  it('el embudo limita ganadas y perdidas por fecha de cierre', async () => {
    const client = await newClient();
    const old = (await newOpportunity({ clientId: client.id, estimatedAmount: '1' })).body.data;
    await stage(old.id, { stage: 'won', closedAt: addDays(today, -40) });
    const recent = (await newOpportunity({ clientId: client.id, estimatedAmount: '1' })).body.data;
    await stage(recent.id, { stage: 'won' });

    const res = await api('get', `/opportunities/pipeline?clientId=${client.id}&closedFrom=${addDays(today, -7)}`);
    assert.equal(res.body.data.stages.find((s) => s.stage === 'won').count, 1);
  });
});

describe('Tarea 9.3 — permisos y aislamiento', () => {
  it('comercial crea y mueve etapas pero no elimina; solo lectura consulta; sin acceso 403', async () => {
    const opp = (await newOpportunity({}, 'sales')).body.data;
    assert.ok(opp.id);
    assert.equal((await stage(opp.id, { stage: 'contacted' }, 'sales')).status, 200);
    assert.equal((await api('delete', `/opportunities/${opp.id}`, 'sales')).status, 403);

    assert.equal((await api('get', '/opportunities/pipeline', 'finance')).status, 200);
    assert.equal((await stage(opp.id, { stage: 'proposal' }, 'finance')).status, 403);
    assert.equal((await api('get', '/opportunities', 'developer')).status, 403);
  });

  it('no permite ver ni modificar oportunidades de otra empresa (404)', async () => {
    const other = await Company.create({ name: 'Otra', slug: `otra-${randomUUID().slice(0, 8)}` });
    otherCompanies.push(other);
    const client = await Client.create({ companyId: other.id, type: 'company', name: 'Ajeno' });
    const foreign = await Opportunity.create({ companyId: other.id, clientId: client.id, title: 'Ajena', currencyCode: 'COP', probability: 10 });

    assert.equal((await api('get', `/opportunities/${foreign.id}`)).status, 404);
    assert.equal((await api('patch', `/opportunities/${foreign.id}`).send({ title: 'Mía' })).status, 404);
    assert.equal((await stage(foreign.id, { stage: 'contacted' })).status, 404);
    assert.equal((await api('delete', `/opportunities/${foreign.id}`)).status, 404);
    const pipeline = await api('get', `/opportunities/pipeline?clientId=${client.id}`);
    assert.equal(pipeline.body.data.open.count, 0);
  });
});
