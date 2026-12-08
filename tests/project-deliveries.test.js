'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const {
  sequelize, Company, CompanySequence, Employee, Project, ProjectMember, ProjectMilestone, ProjectVersion,
  ProjectStatusHistory, AuditLog,
} = require('../src/api/models');
const { todayIn, addDays } = require('../src/utils/dates');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const trackedUsers = [];
const tokens = {};
const users = {};
const otherCompanies = [];
let nexoon;
let today;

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
  await loginAs('admin', 'admin');
  await loginAs('developer', 'dev'); // solo lectura, ve solo donde participa
});

after(async () => {
  const companyIds = [nexoon.id, ...otherCompanies.map((c) => c.id)];
  await ProjectVersion.destroy({ where: { companyId: companyIds } });
  await ProjectMilestone.destroy({ where: { companyId: companyIds } });
  await ProjectMember.destroy({ where: { companyId: companyIds } });
  await ProjectStatusHistory.destroy({ where: { companyId: companyIds } });
  await Project.destroy({ where: { companyId: companyIds } });
  await CompanySequence.destroy({ where: { companyId: companyIds } });
  await Employee.destroy({ where: { companyId: companyIds } });
  await AuditLog.destroy({ where: { companyId: nexoon.id } });
  await removeTestUsers(trackedUsers);
  await Company.destroy({ where: { id: otherCompanies.map((c) => c.id) } });
  await sequelize.close();
});

const api = (method, path, who = 'admin') =>
  request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);

async function newProject(extra = {}) {
  return (await api('post', '/projects').send({ name: `Proyecto ${randomUUID().slice(0, 6)}`, category: 'custom_software', ...extra })).body.data;
}

const addMilestone = (projectId, body) => api('post', `/projects/${projectId}/milestones`).send({ title: 'Entrega del módulo de facturación', dueDate: addDays(today, 10), ...body });
const addVersion = (projectId, body) => api('post', `/projects/${projectId}/versions`).send({ version: '1.0.0', ...body });

/* ------------------------------------------------------------------ */

describe('Tarea 11.3 — entregas (hitos)', () => {
  it('crea pendiente, marca atraso si la fecha pasó y audita', async () => {
    const project = await newProject();
    const res = await addMilestone(project.id, { description: 'Facturación electrónica y reportes' });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.status, 'pending');
    assert.equal(res.body.data.isLate, false);
    assert.ok(await AuditLog.findOne({ where: { action: 'project_milestone.created', entityId: res.body.data.id } }));

    const late = await addMilestone(project.id, { title: 'Entrega atrasada', dueDate: addDays(today, -3) });
    assert.equal(late.body.data.isLate, true);

    const list = (await api('get', `/projects/${project.id}/milestones`)).body.data;
    assert.deepEqual(list.map((m) => m.title), ['Entrega atrasada', 'Entrega del módulo de facturación'], 'ordenadas por fecha');
  });

  it('entregar guarda la fecha real (no futura) y calcula los días de retraso', async () => {
    const project = await newProject();
    const milestone = (await addMilestone(project.id, { dueDate: addDays(today, -5) })).body.data;

    assert.equal((await api('post', `/project-milestones/${milestone.id}/status`).send({ status: 'delivered', deliveredAt: addDays(today, 1) })).status, 422);
    const delivered = await api('post', `/project-milestones/${milestone.id}/status`).send({ status: 'delivered' });
    assert.equal(delivered.status, 200);
    assert.equal(delivered.body.data.deliveredAt, today);
    assert.equal(delivered.body.data.isLate, false);
    assert.equal(delivered.body.data.daysLate, 5);
    assert.equal((await api('post', `/project-milestones/${milestone.id}/status`).send({ status: 'delivered' })).status, 409);
    assert.ok(await AuditLog.findOne({ where: { action: 'project_milestone.delivered', entityId: milestone.id } }));
  });

  it('solo se editan las pendientes; reabrir borra la fecha real; cancelar no admite fecha', async () => {
    const project = await newProject();
    const milestone = (await addMilestone(project.id)).body.data;

    const moved = await api('patch', `/project-milestones/${milestone.id}`).send({ dueDate: addDays(today, 20), title: 'Entrega final' });
    assert.equal(moved.body.data.title, 'Entrega final');

    assert.equal((await api('post', `/project-milestones/${milestone.id}/status`).send({ status: 'cancelled', deliveredAt: today })).status, 422);
    await api('post', `/project-milestones/${milestone.id}/status`).send({ status: 'cancelled' });
    assert.equal((await api('patch', `/project-milestones/${milestone.id}`).send({ title: 'Otra' })).status, 409);

    await api('post', `/project-milestones/${milestone.id}/status`).send({ status: 'delivered' });
    const reopened = await api('post', `/project-milestones/${milestone.id}/status`).send({ status: 'pending' });
    assert.equal(reopened.body.data.deliveredAt, null);
    assert.equal((await api('patch', `/project-milestones/${milestone.id}`).send({ status: 'delivered' })).status, 422, 'el estado no se cambia por PATCH');
  });

  it('valida título y fecha', async () => {
    const project = await newProject();
    assert.equal((await addMilestone(project.id, { title: 'X' })).status, 422);
    assert.equal((await addMilestone(project.id, { dueDate: '30/11/2026' })).status, 422);
    assert.equal((await api('post', `/projects/${project.id}/milestones`).send({ title: 'Sin fecha' })).status, 422);
  });
});

describe('Tarea 11.3 — versiones', () => {
  it('registra versiones (hoy por defecto, quién la publicó) sin repetir el número', async () => {
    const project = await newProject();
    const first = await addVersion(project.id, { notes: 'Primera versión en producción', releasedAt: addDays(today, -30) });
    assert.equal(first.status, 201);
    assert.equal(first.body.data.environment, 'production');
    assert.equal(first.body.data.releasedBy.id, users.admin.id);

    const second = await addVersion(project.id, { version: 'v1.1.0' });
    assert.equal(second.body.data.releasedAt, today);

    const duplicate = await addVersion(project.id, { version: '1.0.0' });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.error.details[0].field, 'version');

    const list = (await api('get', `/projects/${project.id}/versions`)).body.data;
    assert.deepEqual(list.map((v) => v.version), ['v1.1.0', '1.0.0'], 'la más reciente primero');

    const other = await newProject();
    assert.equal((await addVersion(other.id, { version: '1.0.0' })).status, 201, 'el mismo número en otro proyecto sí');
  });

  it('valida el formato y la fecha; corrige notas, ambiente y número', async () => {
    const project = await newProject();
    for (const version of ['uno', '1..2', '1.2.3.4.5', '']) {
      assert.equal((await addVersion(project.id, { version })).status, 422, `debería rechazar "${version}"`);
    }
    assert.equal((await addVersion(project.id, { version: '2.0.0-beta.1', environment: 'staging' })).status, 201);
    assert.equal((await addVersion(project.id, { version: '2.0.0', releasedAt: addDays(today, 2) })).status, 422);

    const v = (await addVersion(project.id, { version: '2.0.1' })).body.data;
    const fixed = await api('patch', `/project-versions/${v.id}`).send({ version: '2.0.2', notes: 'Corrige cálculo de IVA' });
    assert.equal(fixed.body.data.version, '2.0.2');
    assert.equal((await api('patch', `/project-versions/${v.id}`).send({ version: '2.0.0-beta.1' })).status, 409);
  });
});

describe('Tarea 11.3 — detalle del proyecto, archivado, visibilidad y aislamiento', () => {
  it('el detalle muestra la próxima entrega pendiente y la versión vigente en producción', async () => {
    const project = await newProject();
    await addMilestone(project.id, { title: 'Más adelante', dueDate: addDays(today, 30) });
    await addMilestone(project.id, { title: 'La próxima', dueDate: addDays(today, 5) });
    await addVersion(project.id, { version: '1.0.0', releasedAt: addDays(today, -10) });
    await addVersion(project.id, { version: '1.1.0', releasedAt: addDays(today, -2) });
    await addVersion(project.id, { version: '1.2.0-rc.1', environment: 'staging' });

    const detail = (await api('get', `/projects/${project.id}`)).body.data;
    assert.equal(detail.nextMilestone.title, 'La próxima');
    assert.equal(detail.currentVersion.version, '1.1.0', 'staging no cuenta como producción');

    const empty = (await api('get', `/projects/${(await newProject()).id}`)).body.data;
    assert.equal(empty.nextMilestone, null);
    assert.equal(empty.currentVersion, null);
  });

  it('con el proyecto archivado no se registran ni modifican entregas o versiones', async () => {
    const project = await newProject();
    const milestone = (await addMilestone(project.id)).body.data;
    await api('post', `/projects/${project.id}/archive`);
    assert.equal((await addMilestone(project.id)).status, 409);
    assert.equal((await addVersion(project.id)).status, 409);
    assert.equal((await api('post', `/project-milestones/${milestone.id}/status`).send({ status: 'delivered' })).status, 409);
    assert.equal((await api('get', `/projects/${project.id}/milestones`)).status, 200, 'consultar sí');
  });

  it('el desarrollador consulta solo si participa y no registra (403); otra empresa 404', async () => {
    const project = await newProject();
    await addMilestone(project.id);
    assert.equal((await api('get', `/projects/${project.id}/milestones`, 'dev')).status, 404);

    const employee = await Employee.create({
      companyId: nexoon.id, userId: users.dev.id, fullName: 'Dev', position: 'Dev', employmentType: 'contractor', hireDate: '2026-01-01',
    });
    await api('post', `/projects/${project.id}/members`).send({ employeeId: employee.id });
    assert.equal((await api('get', `/projects/${project.id}/milestones`, 'dev')).status, 200);
    assert.equal((await api('get', `/projects/${project.id}/versions`, 'dev')).status, 200);
    assert.equal((await api('post', `/projects/${project.id}/versions`, 'dev').send({ version: '9.0.0' })).status, 403);

    const company = await Company.create({ name: 'Otra', slug: `otra-${randomUUID().slice(0, 8)}` });
    otherCompanies.push(company);
    const foreign = await Project.create({ companyId: company.id, code: 'PRJ-9997', name: 'Ajeno', category: 'other', currencyCode: 'COP' });
    const foreignMilestone = await ProjectMilestone.create({ companyId: company.id, projectId: foreign.id, title: 'Ajena', dueDate: today });
    assert.equal((await api('get', `/projects/${foreign.id}/milestones`)).status, 404);
    assert.equal((await api('post', `/project-milestones/${foreignMilestone.id}/status`).send({ status: 'delivered' })).status, 404);
  });
});
