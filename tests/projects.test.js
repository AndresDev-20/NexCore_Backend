'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const {
  sequelize, Company, CompanySetting, CompanySequence, Role, Permission, RolePermission, UserRole,
  Client, Opportunity, Employee, Project, ProjectMember, ProjectStatusHistory, AuditLog,
} = require('../src/api/models');
const { todayIn } = require('../src/utils/dates');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const trackedUsers = [];
const customRoleIds = [];
const tokens = {};
const otherCompanies = [];
let nexoon;
let originalPrefix;
let today;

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
  today = todayIn(nexoon.timezone);
  originalPrefix = (await CompanySetting.findOne({ where: { companyId: nexoon.id } })).projectCodePrefix;
  await loginAs('admin', 'admin'); // projects.* + projects.financial
  await loginAs('project_manager', 'pm'); // leer, crear, editar; sin precios ni archivar
  await loginAs('finance', 'finance'); // leer + precios
  await loginAs('developer', 'developer'); // solo leer
  await loginAs(await customRole('auditor', ['audit.read']), 'auditor');
});

after(async () => {
  const companyIds = [nexoon.id, ...otherCompanies.map((c) => c.id)];
  await ProjectMember.destroy({ where: { companyId: companyIds } });
  await ProjectStatusHistory.destroy({ where: { companyId: companyIds } });
  await Project.destroy({ where: { companyId: companyIds } });
  await CompanySequence.destroy({ where: { companyId: companyIds } });
  await Opportunity.destroy({ where: { companyId: companyIds } });
  await Client.destroy({ where: { companyId: companyIds } });
  await Employee.destroy({ where: { companyId: companyIds } });
  await CompanySetting.update({ projectCodePrefix: originalPrefix }, { where: { companyId: nexoon.id } });
  await AuditLog.destroy({ where: { companyId: nexoon.id } });
  await removeTestUsers(trackedUsers);
  await UserRole.destroy({ where: { roleId: customRoleIds } });
  await Role.destroy({ where: { id: customRoleIds } });
  await Company.destroy({ where: { id: otherCompanies.map((c) => c.id) } });
  await sequelize.close();
});

const api = (method, path, who = 'admin') =>
  request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);

const base = (extra = {}) => ({ name: 'Plataforma de facturación', category: 'custom_software', ...extra });

async function newClient(extra = {}) {
  return Client.create({ companyId: nexoon.id, type: 'company', name: `Cliente ${randomUUID().slice(0, 6)}`, ...extra });
}

async function newEmployee(extra = {}) {
  return Employee.create({
    companyId: nexoon.id, fullName: `Colaborador ${randomUUID().slice(0, 4)}`, position: 'PM', employmentType: 'employee', hireDate: '2026-01-01', ...extra,
  });
}

async function wonOpportunity(clientId) {
  return Opportunity.create({
    companyId: nexoon.id, clientId, title: 'Negocio ganado', stage: 'won', estimatedAmount: '1000', currencyCode: 'COP', probability: 100, closedAt: today,
  });
}

/* ------------------------------------------------------------------ */

describe('Tarea 11.1 — crear proyectos y su código', () => {
  it('crea con código consecutivo, estado idea, moneda base, historial y auditoría', async () => {
    const first = await api('post', '/projects').send(base());
    const second = await api('post', '/projects').send(base({ name: 'Segundo' }));

    assert.equal(first.status, 201);
    const project = first.body.data;
    assert.match(project.code, /^PRJ-\d{4}$/);
    assert.equal(Number(second.body.data.code.slice(4)), Number(project.code.slice(4)) + 1, 'consecutivo');
    assert.equal(project.status, 'idea');
    assert.equal(project.priority, 'medium');
    assert.equal(project.currencyCode, 'COP');
    assert.deepEqual(project.technologies, []);

    const history = await api('get', `/projects/${project.id}/status-history`);
    assert.equal(history.body.data.length, 1);
    assert.equal(history.body.data[0].fromStatus, null);
    assert.equal(history.body.data[0].toStatus, 'idea');
    assert.ok(await AuditLog.findOne({ where: { action: 'project.created', entityId: project.id } }));
  });

  it('creaciones simultáneas nunca repiten el código', async () => {
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => api('post', '/projects').send(base({ name: `Paralelo ${i}` }))));
    assert.ok(results.every((r) => r.status === 201), 'todas se crean');
    const codes = results.map((r) => r.body.data.code);
    assert.equal(new Set(codes).size, codes.length);
  });

  it('usa el prefijo vigente de Preferencias y el número continúa', async () => {
    const before = (await api('post', '/projects').send(base())).body.data.code;
    await CompanySetting.update({ projectCodePrefix: 'NEX-' }, { where: { companyId: nexoon.id } });
    const after = (await api('post', '/projects').send(base())).body.data.code;
    await CompanySetting.update({ projectCodePrefix: originalPrefix }, { where: { companyId: nexoon.id } });

    assert.match(after, /^NEX-\d{4}$/);
    assert.equal(Number(after.slice(4)), Number(before.slice(4)) + 1);
  });

  it('valida categoría, estado inicial, URLs, fechas y tecnologías (sin repetidas)', async () => {
    const cases = [
      { category: 'game' },
      { status: 'finished' },
      { repositoryUrl: 'github.com/nexoon' },
      { startDate: '2026-05-01', estimatedDeliveryDate: '2026-04-01' },
      { technologies: 'React' },
      { technologies: ['x'.repeat(41)] },
      { developmentPrice: '1.000,50' },
    ];
    for (const extra of cases) {
      const res = await api('post', '/projects').send(base(extra));
      assert.equal(res.status, 422, `debería rechazar ${JSON.stringify(extra)}`);
    }

    const ok = await api('post', '/projects').send(base({ technologies: [' React ', 'node.js', 'react', 'Node.js', 'MySQL'] }));
    assert.deepEqual(ok.body.data.technologies, ['React', 'node.js', 'MySQL']);
  });

  it('crear en producción registra hoy como entrega real', async () => {
    const res = await api('post', '/projects').send(base({ status: 'production' }));
    assert.equal(res.body.data.actualDeliveryDate, today);
  });
});

describe('Tarea 11.1 — cliente, oportunidad y responsable', () => {
  it('sin cliente (producto propio) y con cliente de la empresa', async () => {
    const own = await api('post', '/projects').send(base({ category: 'own_product', name: 'NexChat' }));
    assert.equal(own.status, 201);
    assert.equal(own.body.data.client, null);

    const client = await newClient();
    const withClient = await api('post', '/projects').send(base({ clientId: client.id }));
    assert.equal(withClient.body.data.client.name, client.name);
  });

  it('la oportunidad debe estar ganada; si no se indica cliente se toma el de la oportunidad', async () => {
    const client = await newClient();
    const won = await wonOpportunity(client.id);
    const res = await api('post', '/projects').send(base({ opportunityId: won.id }));
    assert.equal(res.status, 201);
    assert.equal(res.body.data.client.id, client.id);
    assert.equal(res.body.data.opportunity.title, 'Negocio ganado');

    const open = await Opportunity.create({ companyId: nexoon.id, clientId: client.id, title: 'Abierta', currencyCode: 'COP', probability: 10 });
    const notWon = await api('post', '/projects').send(base({ opportunityId: open.id }));
    assert.equal(notWon.status, 422);
    assert.equal(notWon.body.error.details[0].field, 'opportunityId');

    const other = await newClient();
    const mismatch = await api('post', '/projects').send(base({ clientId: other.id, opportunityId: won.id }));
    assert.equal(mismatch.status, 422);
  });

  it('cliente archivado o de otra empresa, y responsable inactivo, se rechazan', async () => {
    const archived = await newClient({ archivedAt: new Date() });
    assert.equal((await api('post', '/projects').send(base({ clientId: archived.id }))).status, 422);

    const company = await Company.create({ name: 'Ajena', slug: `ajena-${randomUUID().slice(0, 8)}` });
    otherCompanies.push(company);
    const foreign = await Client.create({ companyId: company.id, type: 'company', name: 'Ajeno' });
    assert.equal((await api('post', '/projects').send(base({ clientId: foreign.id }))).status, 422);

    const inactive = await newEmployee({ status: 'inactive', endDate: '2026-06-01' });
    const res = await api('post', '/projects').send(base({ managerEmployeeId: inactive.id }));
    assert.equal(res.status, 422);
    assert.equal(res.body.error.details[0].field, 'managerEmployeeId');

    const manager = await newEmployee();
    const ok = await api('post', '/projects').send(base({ managerEmployeeId: manager.id }));
    assert.equal(ok.body.data.manager.fullName, manager.fullName);
  });

  it('cambiar el cliente desvincula la oportunidad de otro cliente', async () => {
    const client = await newClient();
    const won = await wonOpportunity(client.id);
    const project = (await api('post', '/projects').send(base({ opportunityId: won.id }))).body.data;

    const other = await newClient();
    const res = await api('patch', `/projects/${project.id}`).send({ clientId: other.id });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.client.id, other.id);
    assert.equal(res.body.data.opportunity, null);
  });
});

describe('Tarea 11.1 — precio protegido (projects.financial)', () => {
  it('sin projects.financial el precio no viaja y no se puede registrar ni cambiar', async () => {
    const project = (await api('post', '/projects').send(base({ developmentPrice: '25000000' }))).body.data;
    assert.equal(project.developmentPrice, '25000000.00');

    const pmView = await api('get', `/projects/${project.id}`, 'pm');
    assert.equal(pmView.status, 200);
    assert.equal('developmentPrice' in pmView.body.data, false);
    assert.equal('currencyCode' in pmView.body.data, false);
    assert.equal((await api('get', `/projects/${project.id}`, 'finance')).body.data.developmentPrice, '25000000.00');

    assert.equal((await api('post', '/projects', 'pm').send(base({ developmentPrice: '100' }))).status, 403);
    assert.equal((await api('patch', `/projects/${project.id}`, 'pm').send({ developmentPrice: '1' })).status, 403);
    assert.equal((await api('patch', `/projects/${project.id}`, 'pm').send({ priority: 'high' })).status, 200, 'el resto sí lo edita');
  });

  it('en la auditoría el precio aparece oculto para quien no tiene projects.financial', async () => {
    const project = (await api('post', '/projects').send(base({ developmentPrice: '7000000' }))).body.data;
    const res = await api('get', `/audit-logs?entityId=${project.id}`, 'auditor');
    const created = res.body.data.find((log) => log.action === 'project.created');
    assert.equal(created.newValues.developmentPrice, '•••');
  });

  it('un precio equivalente no genera cambios', async () => {
    const project = (await api('post', '/projects').send(base({ developmentPrice: '5000000' }))).body.data;
    await api('patch', `/projects/${project.id}`).send({ developmentPrice: '5000000.00', technologies: [] });
    assert.equal(await AuditLog.count({ where: { action: 'project.updated', entityId: project.id } }), 0);
  });
});

describe('Tarea 11.1 — estados e historial', () => {
  it('cambia de estado con historial; producción registra la entrega real; misma etapa 409', async () => {
    const project = (await api('post', '/projects').send(base({ status: 'approved' }))).body.data;

    assert.equal((await api('post', `/projects/${project.id}/status`).send({ status: 'development' })).status, 200);
    const production = await api('post', `/projects/${project.id}/status`).send({ status: 'production', note: 'Salida a producción' });
    assert.equal(production.body.data.actualDeliveryDate, today);
    assert.equal((await api('post', `/projects/${project.id}/status`).send({ status: 'production' })).status, 409);
    assert.equal((await api('patch', `/projects/${project.id}`).send({ status: 'idea' })).status, 422, 'PATCH no cambia el estado');

    const history = (await api('get', `/projects/${project.id}/status-history`)).body.data;
    assert.deepEqual(history.map((h) => h.toStatus), ['production', 'development', 'approved']);
    assert.equal(history[0].note, 'Salida a producción');
    assert.equal(history[0].fromStatus, 'development');
  });

  it('reabrir un proyecto finalizado o cancelado exige nota', async () => {
    const project = (await api('post', '/projects').send(base())).body.data;
    await api('post', `/projects/${project.id}/status`).send({ status: 'cancelled' });

    const noNote = await api('post', `/projects/${project.id}/status`).send({ status: 'development' });
    assert.equal(noNote.status, 422);
    assert.equal(noNote.body.error.details[0].field, 'note');
    const ok = await api('post', `/projects/${project.id}/status`).send({ status: 'development', note: 'El cliente retomó el proyecto' });
    assert.equal(ok.status, 200);
  });
});

describe('Tarea 11.1 — archivar, listado, permisos y aislamiento', () => {
  it('no se archiva en curso; archivado no se modifica ni aparece por defecto', async () => {
    const project = (await api('post', '/projects').send(base({ name: 'Proyecto para archivar', status: 'development' }))).body.data;
    assert.equal((await api('post', `/projects/${project.id}/archive`)).status, 409);

    await api('post', `/projects/${project.id}/status`).send({ status: 'finished' });
    assert.equal((await api('post', `/projects/${project.id}/archive`, 'pm')).status, 403, 'archivar exige projects.delete');
    const archived = await api('post', `/projects/${project.id}/archive`);
    assert.equal(archived.body.data.isArchived, true);
    assert.equal((await api('patch', `/projects/${project.id}`).send({ name: 'Otro' })).status, 409);
    assert.equal((await api('post', `/projects/${project.id}/status`).send({ status: 'maintenance', note: 'x'.repeat(5) })).status, 409);

    assert.equal((await api('get', '/projects?search=para%20archivar')).body.data.length, 0);
    assert.equal((await api('get', '/projects?search=para%20archivar&archived=true')).body.data.length, 1);
    assert.equal((await api('post', `/projects/${project.id}/unarchive`)).body.data.isArchived, false);
  });

  it('filtra por estado, grupo, cliente, responsable y busca por código', async () => {
    const client = await newClient();
    const manager = await newEmployee();
    const project = (await api('post', '/projects').send(base({ clientId: client.id, managerEmployeeId: manager.id, status: 'testing' }))).body.data;

    assert.deepEqual((await api('get', `/projects?clientId=${client.id}`)).body.data.map((p) => p.id), [project.id]);
    assert.deepEqual((await api('get', `/projects?managerId=${manager.id}&group=active`)).body.data.map((p) => p.id), [project.id]);
    assert.equal((await api('get', `/projects?managerId=${manager.id}&group=closed`)).body.data.length, 0);
    assert.equal((await api('get', `/projects?search=${project.code}`)).body.data[0].id, project.id);
    const testing = (await api('get', '/projects?status=testing&limit=100')).body.data;
    assert.ok(testing.every((p) => p.status === 'testing'));
  });

  it('solo lectura consulta; crear y editar exigen permiso', async () => {
    const project = (await api('post', '/projects').send(base())).body.data;
    assert.equal((await api('get', '/projects', 'developer')).status, 200);
    assert.equal((await api('post', '/projects', 'developer').send(base())).status, 403);
    assert.equal((await api('post', `/projects/${project.id}/status`, 'developer').send({ status: 'approved' })).status, 403);
    assert.equal((await api('post', '/projects', 'pm').send(base())).status, 201);
  });

  it('no permite ver ni modificar proyectos de otra empresa (404)', async () => {
    const company = await Company.create({ name: 'Otra', slug: `otra-${randomUUID().slice(0, 8)}` });
    otherCompanies.push(company);
    const foreign = await Project.create({ companyId: company.id, code: 'PRJ-9999', name: 'Ajeno', category: 'other', currencyCode: 'COP' });

    assert.equal((await api('get', `/projects/${foreign.id}`)).status, 404);
    assert.equal((await api('patch', `/projects/${foreign.id}`).send({ name: 'Mío' })).status, 404);
    assert.equal((await api('post', `/projects/${foreign.id}/status`).send({ status: 'approved' })).status, 404);
    assert.equal((await api('get', `/projects/${foreign.id}/status-history`)).status, 404);
    assert.equal((await api('get', '/projects?search=PRJ-9999&archived=all')).body.data.length, 0);
  });
});
