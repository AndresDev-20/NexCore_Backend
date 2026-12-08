'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const {
  sequelize, Company, CompanySequence, Employee, Project, ProjectMember, ProjectStatusHistory, AuditLog,
  Role, Permission, RolePermission, UserRole,
} = require('../src/api/models');
const { todayIn, addDays } = require('../src/utils/dates');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const trackedUsers = [];
const customRoleIds = [];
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
  await loginAs('project_manager', 'pm'); // projects.create → ve todos
  await loginAs('developer', 'dev'); // solo lectura → ve solo donde participa
  await loginAs('developer', 'devNoEmployee'); // desarrollador sin colaborador vinculado
  await loginAs('finance', 'finance'); // projects.read_all
  await loginAs('sales', 'sales'); // projects.read_all
});

after(async () => {
  const companyIds = [nexoon.id, ...otherCompanies.map((c) => c.id)];
  await ProjectMember.destroy({ where: { companyId: companyIds } });
  await ProjectStatusHistory.destroy({ where: { companyId: companyIds } });
  await Project.destroy({ where: { companyId: companyIds } });
  await CompanySequence.destroy({ where: { companyId: companyIds } });
  await Employee.destroy({ where: { companyId: companyIds } });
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

async function newProject(extra = {}) {
  const res = await api('post', '/projects').send({ name: `Proyecto ${randomUUID().slice(0, 6)}`, category: 'custom_software', ...extra });
  return res.body.data;
}

async function newEmployee(extra = {}) {
  return Employee.create({
    companyId: nexoon.id, fullName: `Colaborador ${randomUUID().slice(0, 4)}`, position: 'Desarrollador', employmentType: 'contractor', hireDate: '2026-01-01', ...extra,
  });
}

const addMember = (projectId, body, who = 'admin') => api('post', `/projects/${projectId}/members`, who).send(body);

/* ------------------------------------------------------------------ */

describe('Tarea 11.2 — agregar miembros', () => {
  it('agrega un colaborador activo con su rol (entrada hoy por defecto) y audita', async () => {
    const project = await newProject();
    const employee = await newEmployee();
    const res = await addMember(project.id, { employeeId: employee.id, role: 'Backend' });

    assert.equal(res.status, 201);
    assert.equal(res.body.data.employee.fullName, employee.fullName);
    assert.equal(res.body.data.role, 'Backend');
    assert.equal(res.body.data.joinedAt, today);
    assert.equal(res.body.data.isActive, true);
    assert.ok(await AuditLog.findOne({ where: { action: 'project_member.added', entityId: res.body.data.id } }));
  });

  it('no repite un miembro activo (409) ni acepta inactivos, ajenos o fechas futuras', async () => {
    const project = await newProject();
    const employee = await newEmployee();
    await addMember(project.id, { employeeId: employee.id });

    const duplicate = await addMember(project.id, { employeeId: employee.id, role: 'QA' });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.error.details[0].field, 'employeeId');

    const inactive = await newEmployee({ status: 'inactive', endDate: '2026-06-01' });
    assert.equal((await addMember(project.id, { employeeId: inactive.id })).status, 422);

    const company = await Company.create({ name: 'Ajena', slug: `ajena-${randomUUID().slice(0, 8)}` });
    otherCompanies.push(company);
    const foreign = await Employee.create({ companyId: company.id, fullName: 'Ajeno', position: 'X', employmentType: 'employee', hireDate: '2026-01-01' });
    assert.equal((await addMember(project.id, { employeeId: foreign.id })).status, 422);

    const future = await addMember(project.id, { employeeId: (await newEmployee()).id, joinedAt: addDays(today, 3) });
    assert.equal(future.status, 422);
    assert.equal((await addMember(project.id, { employeeId: (await newEmployee()).id, role: 'X' })).status, 422, 'rol muy corto');
  });

  it('con el proyecto archivado no se modifica el equipo', async () => {
    const project = await newProject();
    await api('post', `/projects/${project.id}/archive`);
    assert.equal((await addMember(project.id, { employeeId: (await newEmployee()).id })).status, 409);
  });
});

describe('Tarea 11.2 — editar y retirar', () => {
  it('cambia el rol; retirar guarda la salida, conserva el historial y permite volver a entrar', async () => {
    const project = await newProject();
    const employee = await newEmployee();
    const member = (await addMember(project.id, { employeeId: employee.id, role: 'Frontend', joinedAt: addDays(today, -10) })).body.data;

    const updated = await api('patch', `/project-members/${member.id}`).send({ role: 'Tech lead' });
    assert.equal(updated.body.data.role, 'Tech lead');

    assert.equal((await api('delete', `/project-members/${member.id}?leftAt=${addDays(today, -11)}`)).status, 422, 'salida antes de la entrada');
    const removed = await api('delete', `/project-members/${member.id}`);
    assert.equal(removed.status, 200);
    assert.equal(removed.body.data.leftAt, today);
    assert.equal(removed.body.data.isActive, false);
    assert.equal((await api('delete', `/project-members/${member.id}`)).status, 409);
    assert.equal((await api('patch', `/project-members/${member.id}`).send({ role: 'QA' })).status, 409);

    assert.equal((await api('get', `/projects/${project.id}/members`)).body.data.length, 0, 'por defecto solo activos');
    const rejoin = await addMember(project.id, { employeeId: employee.id, role: 'Backend' });
    assert.equal(rejoin.status, 201, 'puede volver a entrar');

    const all = (await api('get', `/projects/${project.id}/members?includeFormer=true`)).body.data;
    assert.equal(all.length, 2);
    assert.equal(all[0].isActive, true, 'los activos primero');
    assert.ok(await AuditLog.findOne({ where: { action: 'project_member.removed', entityId: member.id } }));
  });
});

describe('Tarea 11.2 — visibilidad por membresía', () => {
  it('el desarrollador ve solo los proyectos donde es miembro activo o responsable', async () => {
    const devEmployee = await newEmployee({ userId: users.dev.id });
    const memberOf = await newProject({ name: 'Visible por miembro' });
    const managed = await newProject({ name: 'Visible por responsable', managerEmployeeId: devEmployee.id });
    const hidden = await newProject({ name: 'Oculto para el desarrollador' });

    const member = (await addMember(memberOf.id, { employeeId: devEmployee.id, role: 'Backend' })).body.data;

    const list = (await api('get', '/projects?limit=100', 'dev')).body.data.map((p) => p.id);
    assert.ok(list.includes(memberOf.id));
    assert.ok(list.includes(managed.id));
    assert.ok(!list.includes(hidden.id));

    assert.equal((await api('get', `/projects/${memberOf.id}`, 'dev')).status, 200);
    assert.equal((await api('get', `/projects/${memberOf.id}/members`, 'dev')).status, 200);
    assert.equal((await api('get', `/projects/${memberOf.id}/status-history`, 'dev')).status, 200);
    assert.equal((await api('get', `/projects/${hidden.id}`, 'dev')).status, 404, 'no se revela que existe');
    assert.equal((await api('get', `/projects/${hidden.id}/members`, 'dev')).status, 404);

    // Al retirarlo deja de verlo
    await api('delete', `/project-members/${member.id}`);
    assert.equal((await api('get', `/projects/${memberOf.id}`, 'dev')).status, 404);
  });

  it('sin colaborador vinculado no ve ningún proyecto; quien puede crear proyectos ve todos', async () => {
    const project = await newProject();
    const res = await api('get', '/projects?limit=100&archived=all', 'devNoEmployee');
    assert.equal(res.status, 200);
    assert.equal(res.body.meta.total, 0);

    const pmList = (await api('get', '/projects?limit=100', 'pm')).body.data.map((p) => p.id);
    assert.ok(pmList.includes(project.id));

    // El resumen por estado también respeta la visibilidad.
    const devSummary = (await api('get', '/projects/summary', 'devNoEmployee')).body.data;
    assert.equal(devSummary.total, 0);
    const pmSummary = (await api('get', '/projects/summary', 'pm')).body.data;
    assert.ok(pmSummary.byStatus.idea >= 1);
    assert.equal(pmSummary.total, Object.values(pmSummary.byStatus).reduce((a, b) => a + b, 0));
  });

  it('projects.read_all: Finanzas y Comercial ven todos; un rol sin ese permiso solo donde participa', async () => {
    const project = await newProject({ name: 'Visible para read_all' });
    for (const who of ['finance', 'sales']) {
      const ids = (await api('get', '/projects?limit=100', who)).body.data.map((p) => p.id);
      assert.ok(ids.includes(project.id), `${who} debería ver todos los proyectos`);
      assert.equal((await api('get', `/projects/${project.id}`, who)).status, 200);
    }

    // Rol propio con permiso de editar proyectos pero sin read_all: solo donde participa.
    const role = await Role.create({ companyId: nexoon.id, slug: `editor_${randomUUID().slice(0, 6)}`, name: `Editor ${randomUUID().slice(0, 4)}` });
    customRoleIds.push(role.id);
    const permissions = await Permission.findAll({ where: { key: ['projects.read', 'projects.update'] } });
    await RolePermission.bulkCreate(permissions.map((p) => ({ roleId: role.id, permissionId: p.id })));
    await loginAs(role.slug, 'editor');
    assert.equal((await api('get', `/projects/${project.id}`, 'editor')).status, 404);
    assert.equal((await api('patch', `/projects/${project.id}`, 'editor').send({ priority: 'high' })).status, 404, 'tampoco lo modifica');

    const editorEmployee = await newEmployee({ userId: users.editor.id });
    await addMember(project.id, { employeeId: editorEmployee.id });
    assert.equal((await api('patch', `/projects/${project.id}`, 'editor').send({ priority: 'high' })).status, 200);
  });

  it('el desarrollador no gestiona el equipo (403) y no se ve el equipo de otra empresa', async () => {
    const project = await newProject();
    assert.equal((await addMember(project.id, { employeeId: (await newEmployee()).id }, 'dev')).status, 403);

    const company = await Company.create({ name: 'Otra', slug: `otra-${randomUUID().slice(0, 8)}` });
    otherCompanies.push(company);
    const foreign = await Project.create({ companyId: company.id, code: 'PRJ-9998', name: 'Ajeno', category: 'other', currencyCode: 'COP' });
    assert.equal((await api('get', `/projects/${foreign.id}/members`)).status, 404);
    assert.equal((await addMember(foreign.id, { employeeId: (await newEmployee()).id })).status, 404);
  });
});
