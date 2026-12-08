'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const { sequelize, Company, Employee, Project, ProjectMember, Task, AuditLog } = require('../src/api/models');
const { addDays } = require('../src/utils/dates');
const { today } = require('../src/services/finance-document.helpers');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const trackedUsers = [];
const tokens = {};
const users = {};
const created = { employees: [], projects: [] };
const otherCompanies = [];
let nexoon;
let day;
let project;
let other;
let dev;
let teammate;

async function loginAs(roleSlug, key) {
  const entry = await createTestUser({ role: roleSlug });
  trackedUsers.push(entry);
  users[key] = entry.user;
  const res = await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password });
  tokens[key] = res.body.data.accessToken;
}

const newEmployee = async (extra = {}) => {
  const employee = await Employee.create({ companyId: nexoon.id, fullName: `Colaborador ${randomUUID().slice(0, 4)}`, position: 'Dev', employmentType: 'employee', hireDate: '2026-01-01', ...extra });
  created.employees.push(employee.id);
  return employee;
};
const newProject = async (extra = {}) => {
  const p = await Project.create({ companyId: nexoon.id, code: `T-${randomUUID().slice(0, 6)}`, name: 'Proyecto', category: 'other', currencyCode: 'COP', ...extra });
  created.projects.push(p.id);
  return p;
};

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  day = await today(nexoon.id);
  await loginAs('project_manager', 'pm'); // todas las tareas (projects.read_all)
  await loginAs('developer', 'dev'); // solo sus proyectos; sin tasks.delete
  await loginAs('sales', 'sales'); // sin tareas
  dev = await newEmployee({ userId: users.dev.id, fullName: 'Diana Dev' });
  teammate = await newEmployee({ fullName: 'Tomás Equipo' });
  project = await newProject();
  other = await newProject();
  await ProjectMember.bulkCreate([
    { companyId: nexoon.id, projectId: project.id, employeeId: dev.id, joinedAt: '2026-01-01' },
    { companyId: nexoon.id, projectId: project.id, employeeId: teammate.id, joinedAt: '2026-01-01' },
  ]);
});

after(async () => {
  await Task.destroy({ where: { projectId: created.projects } });
  await ProjectMember.destroy({ where: { projectId: created.projects } });
  await Project.destroy({ where: { id: created.projects } });
  await Employee.destroy({ where: { id: created.employees } });
  await AuditLog.destroy({ where: { companyId: nexoon.id, entityType: 'task' } });
  await removeTestUsers(trackedUsers);
  await Company.destroy({ where: { id: otherCompanies.map((c) => c.id) } });
  await sequelize.close();
});

const api = (method, path, who = 'pm') =>
  request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);

async function newTask(body = {}, who = 'pm') {
  const res = await api('post', '/tasks', who).send({ projectId: project.id, title: `Tarea ${randomUUID().slice(0, 4)}`, ...body });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}

const column = async (status) => (await Task.findAll({ where: { projectId: project.id, status }, order: [['position', 'ASC']] })).map((t) => t.title);

describe('Tareas', () => {
  it('crea tareas al final de su columna, con responsable miembro del proyecto y vencimiento calculado', async () => {
    const a = await newTask({ title: 'Diseñar el login', priority: 'high', assigneeEmployeeId: dev.id, dueDate: addDays(day, -1), estimatedHours: 6 });
    assert.equal(a.status, 'pending');
    assert.equal(a.assignee.fullName, 'Diana Dev');
    assert.equal(a.estimatedHours, '6.00');
    assert.equal(a.isOverdue, true);
    const b = await newTask({ title: 'Configurar CI' });
    assert.ok(b.position > a.position, 'queda al final');

    const outsider = await newEmployee();
    const notMember = await api('post', '/tasks').send({ projectId: project.id, title: 'Externa', assigneeEmployeeId: outsider.id });
    assert.equal(notMember.status, 422);
    assert.equal(notMember.body.error.details[0].field, 'assigneeEmployeeId');
    assert.equal((await api('post', '/tasks').send({ projectId: project.id, title: 'x' })).status, 422);
    assert.equal((await api('post', '/tasks').send({ projectId: project.id, title: 'Horas', estimatedHours: '0' })).status, 422);

    const archived = await newProject({ archivedAt: new Date() });
    assert.equal((await api('post', '/tasks').send({ projectId: archived.id, title: 'En archivado' })).status, 409);
    assert.ok(await AuditLog.findOne({ where: { entityType: 'task', entityId: a.id, action: 'task.created' } }));
  });

  it('el tablero reordena la columna destino y fija o limpia las fechas de cierre', async () => {
    const t1 = await newTask({ title: 'Uno', status: 'in_progress' });
    const t2 = await newTask({ title: 'Dos', status: 'in_progress' });
    const t3 = await newTask({ title: 'Tres' });

    // "Tres" pasa a En progreso, arriba de todo.
    const moved = await api('post', `/tasks/${t3.id}/move`).send({ status: 'in_progress', index: 0 });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.deepEqual(await column('in_progress'), ['Tres', 'Uno', 'Dos']);

    // Reordenar dentro de la misma columna: "Uno" al final.
    await api('post', `/tasks/${t1.id}/move`).send({ status: 'in_progress', index: 5 });
    assert.deepEqual(await column('in_progress'), ['Tres', 'Dos', 'Uno']);

    const done = await api('post', `/tasks/${t2.id}/move`).send({ status: 'done' });
    assert.ok(done.body.data.completedAt);
    assert.equal(done.body.data.isOverdue, false);
    const reopened = await api('post', `/tasks/${t2.id}/move`).send({ status: 'in_review', index: 0 });
    assert.equal(reopened.body.data.completedAt, null);
    const cancelled = await api('post', `/tasks/${t1.id}/move`).send({ status: 'cancelled' });
    assert.ok(cancelled.body.data.cancelledAt);

    const actions = (await AuditLog.findAll({ where: { entityType: 'task', entityId: t2.id }, order: [['seq', 'ASC']] })).map((a) => a.action);
    assert.deepEqual(actions, ['task.created', 'task.completed', 'task.reopened']);
  });

  it('edita los datos (no el proyecto) y valida el nuevo responsable', async () => {
    const t = await newTask({ title: 'Editar' });
    const res = await api('patch', `/tasks/${t.id}`).send({ title: 'Editada', priority: 'urgent', assigneeEmployeeId: teammate.id, estimatedHours: '2.5', description: 'Detalle' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.title, 'Editada');
    assert.equal(res.body.data.assignee.id, teammate.id);
    assert.equal(res.body.data.estimatedHours, '2.50');
    const outsider = await newEmployee();
    assert.equal((await api('patch', `/tasks/${t.id}`).send({ assigneeEmployeeId: outsider.id })).status, 422);
    const unassigned = await api('patch', `/tasks/${t.id}`).send({ assigneeEmployeeId: null });
    assert.equal(unassigned.body.data.assignee, null);
  });

  it('visibilidad: el desarrollador solo ve las tareas de sus proyectos; "mis tareas", vencidas y permisos', async () => {
    const mine = await newTask({ title: 'Mía', assigneeEmployeeId: dev.id });
    const hidden = (await api('post', '/tasks').send({ projectId: other.id, title: 'De otro proyecto' })).body.data;

    const devList = await api('get', '/tasks?limit=100', 'dev');
    assert.equal(devList.status, 200);
    assert.ok(devList.body.data.some((t) => t.id === mine.id));
    assert.ok(!devList.body.data.some((t) => t.id === hidden.id));
    assert.equal((await api('get', `/tasks/${hidden.id}`, 'dev')).status, 404);
    assert.equal((await api('post', '/tasks', 'dev').send({ projectId: other.id, title: 'Intento' })).status, 404);

    const myTasks = await api('get', '/tasks?mine=true&limit=100', 'dev');
    assert.ok(myTasks.body.data.length > 0);
    assert.ok(myTasks.body.data.every((t) => t.assignee?.id === dev.id));
    // PM no tiene colaborador vinculado: "mis tareas" no confunde con las sin asignar.
    assert.equal((await api('get', '/tasks?mine=true', 'pm')).body.data.length, 0);

    const overdue = await api('get', `/tasks?overdue=true&projectId=${project.id}&limit=100`);
    assert.ok(overdue.body.data.length > 0);
    assert.ok(overdue.body.data.every((t) => t.isOverdue));
    const board = await api('get', `/tasks?projectId=${project.id}&status=in_progress,done&limit=100`);
    assert.ok(board.body.data.every((t) => ['in_progress', 'done'].includes(t.status)));

    // Por defecto (sin proyecto) se ocultan completadas y canceladas.
    assert.ok((await api('get', '/tasks?limit=100')).body.data.every((t) => !['done', 'cancelled'].includes(t.status)));

    assert.equal((await api('get', '/tasks', 'sales')).status, 403);
    assert.equal((await api('delete', `/tasks/${mine.id}`, 'dev')).status, 403);
    assert.equal((await api('delete', `/tasks/${mine.id}`)).status, 204);
    assert.equal((await api('get', `/tasks/${mine.id}`)).status, 404);
    assert.ok(await AuditLog.findOne({ where: { entityType: 'task', entityId: mine.id, action: 'task.deleted' } }));

    const company = await Company.create({ name: 'Ajena', slug: `ajena-${randomUUID().slice(0, 8)}` });
    otherCompanies.push(company);
    const foreignProject = await Project.create({ companyId: company.id, code: 'X-1', name: 'Ajeno', category: 'other', currencyCode: 'COP' });
    const foreign = await Task.create({ companyId: company.id, projectId: foreignProject.id, title: 'Ajena' });
    assert.equal((await api('get', `/tasks/${foreign.id}`)).status, 404);
    await foreign.destroy();
    await foreignProject.destroy();
  });

  it('calendario: rango de fechas límite con dueAfter y dueBefore', async () => {
    const calendar = await newProject();
    const make = (title, dueDate) => api('post', '/tasks').send({ projectId: calendar.id, title, dueDate });
    await make('Antes del mes', '2026-02-27');
    await make('Inicio del mes', '2026-03-01');
    await make('Fin del mes', '2026-03-31');
    await make('Después del mes', '2026-04-01');
    const res = await api('get', `/tasks?projectId=${calendar.id}&dueAfter=2026-03-01&dueBefore=2026-03-31&includeClosed=true`);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.map((t) => t.title).sort(), ['Fin del mes', 'Inicio del mes']);
    assert.equal((await api('get', '/tasks?dueAfter=03-2026')).status, 422);
  });
});
