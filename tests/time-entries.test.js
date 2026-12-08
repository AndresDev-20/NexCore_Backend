'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const { sequelize, Company, Employee, Project, ProjectMember, Task, TimeEntry, AuditLog } = require('../src/api/models');
const { todayIn, addDays } = require('../src/utils/dates');
const currencyService = require('../src/services/currency.service');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const trackedUsers = [];
const tokens = {};
const users = {};
const emp = {};
const created = { employees: [], projects: [] };
let nexoon;
let project;
let other;
let task;
let today;

async function loginAs(roleSlug, key) {
  const entry = await createTestUser({ role: roleSlug });
  trackedUsers.push(entry);
  users[key] = entry.user;
  const res = await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password });
  tokens[key] = res.body.data.accessToken;
}

async function employee(key, data) {
  const e = await Employee.create({ companyId: nexoon.id, userId: users[key]?.id ?? null, fullName: `Colab ${key}`, position: 'Dev', employmentType: 'employee', hireDate: '2026-01-01', ...data });
  created.employees.push(e.id);
  emp[key] = e;
  return e;
}

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  today = todayIn((await currencyService.getBaseCurrency(nexoon.id)).timezone);
  await loginAs('superadmin', 'super'); // ve costos
  await loginAs('project_manager', 'pm'); // projects.update, sin team.costs
  await loginAs('developer', 'dev'); // miembro, con costo por hora
  await loginAs('developer', 'lead'); // responsable del proyecto
  await loginAs('developer', 'stranger'); // no es miembro
  await loginAs('sales', 'sales'); // sin tareas
  await employee('dev', { hourlyCost: '50000.00' });
  await employee('lead', { hourlyCost: '80000.00' });
  await employee('stranger', {});
  await employee('nocost', {}); // sin usuario ni costo por hora

  project = await Project.create({ companyId: nexoon.id, code: `H-${randomUUID().slice(0, 6)}`, name: 'Proyecto horas', category: 'other', currencyCode: 'COP', managerEmployeeId: emp.lead.id });
  other = await Project.create({ companyId: nexoon.id, code: `H-${randomUUID().slice(0, 6)}`, name: 'Otro proyecto', category: 'other', currencyCode: 'COP' });
  created.projects.push(project.id, other.id);
  await ProjectMember.create({ companyId: nexoon.id, projectId: project.id, employeeId: emp.dev.id, joinedAt: '2026-01-01' });
  await ProjectMember.create({ companyId: nexoon.id, projectId: project.id, employeeId: emp.nocost.id, joinedAt: '2026-01-01' });
  await ProjectMember.create({ companyId: nexoon.id, projectId: other.id, employeeId: emp.stranger.id, joinedAt: '2026-01-01' });
  task = await Task.create({ companyId: nexoon.id, projectId: project.id, title: 'Tarea con horas' });
});

after(async () => {
  await TimeEntry.destroy({ where: { projectId: created.projects } });
  await Task.destroy({ where: { projectId: created.projects } });
  await ProjectMember.destroy({ where: { projectId: created.projects } });
  await Project.destroy({ where: { id: created.projects } });
  await Employee.destroy({ where: { id: created.employees } });
  await AuditLog.destroy({ where: { companyId: nexoon.id, entityType: ['time_entry', 'task'] } });
  await removeTestUsers(trackedUsers);
  await sequelize.close();
});

const api = (method, path, who) => request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);

describe('Registro de horas', () => {
  it('cada colaborador registra las suyas con el costo congelado; el costo solo lo ve team.costs', async () => {
    const res = await api('post', '/time-entries', 'dev').send({ projectId: project.id, taskId: task.id, minutes: 90, description: 'Maquetación', billable: true });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const entry = res.body.data;
    assert.equal(entry.employee.id, emp.dev.id, 'por defecto, el colaborador del usuario');
    assert.equal(entry.workDate, today);
    assert.equal(entry.hours, '1.50');
    assert.equal(entry.hasCost, true);
    assert.equal(entry.hourlyCost, undefined, 'el desarrollador no ve costos');

    const seen = (await api('get', `/time-entries/${entry.id}`, 'super')).body.data;
    assert.equal(seen.hourlyCost, '50000.00');
    assert.equal(seen.costAmount, '75000.00');

    // Cambiar el costo del colaborador no altera lo registrado; editar minutos recalcula con el congelado.
    await emp.dev.update({ hourlyCost: '99999.00' });
    const edited = await api('patch', `/time-entries/${entry.id}`, 'dev').send({ minutes: 45 });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    const after = (await api('get', `/time-entries/${entry.id}`, 'super')).body.data;
    assert.equal(after.hourlyCost, '50000.00');
    assert.equal(after.costAmount, '37500.00');
    await emp.dev.update({ hourlyCost: '50000.00' });

    const logs = await AuditLog.findAll({ where: { entityType: 'time_entry', entityId: entry.id }, order: [['seq', 'ASC']] });
    assert.deepEqual(logs.map((l) => l.action), ['time_entry.created', 'time_entry.updated']);
  });

  it('quién registra para otros: el responsable del proyecto o projects.update', async () => {
    const byLead = await api('post', '/time-entries', 'lead').send({ projectId: project.id, employeeId: emp.dev.id, minutes: 30 });
    assert.equal(byLead.status, 201, JSON.stringify(byLead.body));
    const byPm = await api('post', '/time-entries', 'pm').send({ projectId: project.id, employeeId: emp.nocost.id, minutes: 60 });
    assert.equal(byPm.status, 201, JSON.stringify(byPm.body));
    assert.equal(byPm.body.data.hasCost, false, 'sin costo por hora no se inventa');
    assert.equal((await api('get', `/time-entries/${byPm.body.data.id}`, 'super')).body.data.costAmount, null);

    // Un miembro no registra horas de otro, ni las edita o elimina.
    const ownByLead = (await api('post', '/time-entries', 'lead').send({ projectId: project.id, minutes: 20 })).body.data;
    assert.equal((await api('post', '/time-entries', 'dev').send({ projectId: project.id, employeeId: emp.lead.id, minutes: 30 })).status, 403);
    assert.equal((await api('patch', `/time-entries/${ownByLead.id}`, 'dev').send({ minutes: 10 })).status, 403);
    assert.equal((await api('delete', `/time-entries/${ownByLead.id}`, 'dev').send()).status, 403);
    // Ajeno al proyecto: ni lo ve.
    assert.equal((await api('post', '/time-entries', 'stranger').send({ projectId: project.id, minutes: 30 })).status, 404);
    assert.equal((await api('get', `/time-entries/${ownByLead.id}`, 'stranger')).status, 404);
    assert.equal((await api('get', '/time-entries', 'sales')).status, 403);
  });

  it('valida participación, tarea, fecha, minutos y el tope de 24 h por día', async () => {
    const post = (body, who = 'pm') => api('post', '/time-entries', who).send({ projectId: project.id, ...body });
    assert.equal((await post({ employeeId: emp.stranger.id, minutes: 30 })).status, 422, 'no es miembro');
    assert.equal((await post({ employeeId: emp.dev.id, minutes: 30, workDate: '2025-12-31' })).status, 422, 'aún no era miembro');
    const otherTask = await Task.create({ companyId: nexoon.id, projectId: other.id, title: 'De otro proyecto' });
    assert.equal((await post({ minutes: 30, taskId: otherTask.id, employeeId: emp.dev.id })).status, 422, 'tarea de otro proyecto');
    assert.equal((await post({ employeeId: emp.dev.id, minutes: 30, workDate: addDays(today, 1) })).status, 422, 'fecha futura');
    assert.equal((await post({ employeeId: emp.dev.id, minutes: 0 })).status, 422);
    assert.equal((await post({ employeeId: emp.dev.id, minutes: 1441 })).status, 422);

    const day = '2026-03-10';
    assert.equal((await post({ employeeId: emp.dev.id, minutes: 1400, workDate: day })).status, 201);
    const over = await post({ employeeId: emp.dev.id, minutes: 41, workDate: day });
    assert.equal(over.status, 422);
    assert.match(over.body.error.details[0].message, /24 h/);
    assert.equal((await post({ employeeId: emp.dev.id, minutes: 40, workDate: day })).status, 201, 'justo 24 h');

    const nocostUser = await post({ minutes: 30 }); // el PM no tiene colaborador vinculado
    assert.equal(nocostUser.status, 422);

    await other.update({ archivedAt: new Date() });
    assert.equal((await api('post', '/time-entries', 'pm').send({ projectId: other.id, employeeId: emp.stranger.id, minutes: 30 })).status, 409, 'archivado');
    await other.update({ archivedAt: null });
  });

  it('listado con filtros y visibilidad; totales por proyecto, colaborador y mes', async () => {
    const mine = await api('get', `/time-entries?mine=true&projectId=${project.id}`, 'dev');
    assert.equal(mine.status, 200);
    assert.ok(mine.body.data.length > 0);
    assert.ok(mine.body.data.every((e) => e.employee.id === emp.dev.id));
    const dates = mine.body.data.map((e) => e.workDate);
    assert.deepEqual([...dates].sort().reverse(), dates, 'más reciente primero');

    const strangerList = await api('get', '/time-entries', 'stranger');
    assert.ok(strangerList.body.data.every((e) => e.project.id !== project.id), 'no ve horas de proyectos ajenos');

    const march = await api('get', `/time-entries/summary?groupBy=employee&projectId=${project.id}&dateFrom=2026-03-01&dateTo=2026-03-31`, 'super');
    assert.equal(march.status, 200, JSON.stringify(march.body));
    assert.equal(march.body.data.items.length, 1);
    assert.equal(march.body.data.items[0].id, emp.dev.id);
    assert.equal(march.body.data.totals.minutes, 1440);
    assert.equal(march.body.data.totals.hours, '24.00');
    assert.equal(march.body.data.totals.cost, '1200000.00');

    const byProject = (await api('get', `/time-entries/summary?projectId=${project.id}&dateFrom=2026-01-01&dateTo=${today}`, 'pm')).body.data;
    assert.equal(byProject.items.length, 1);
    assert.equal(byProject.totals.cost, undefined, 'sin team.costs no hay costos');
    const all = await TimeEntry.findAll({ where: { projectId: project.id } });
    assert.equal(byProject.totals.minutes, all.reduce((n, e) => n + e.minutes, 0));
    assert.equal(byProject.totals.minutesWithoutCost, all.filter((e) => e.hourlyCost === null).reduce((n, e) => n + e.minutes, 0));

    const byMonth = (await api('get', `/time-entries/summary?groupBy=month&projectId=${project.id}&dateFrom=2026-01-01&dateTo=${today}`, 'super')).body.data;
    assert.ok(byMonth.items.some((m) => m.id === '2026-03'));
    assert.equal((await api('get', '/time-entries/summary?dateFrom=2026-05-01&dateTo=2026-04-01', 'pm')).status, 422);

    const strangerSummary = (await api('get', `/time-entries/summary?projectId=${project.id}&dateFrom=2026-01-01&dateTo=${today}`, 'stranger')).body.data;
    assert.equal(strangerSummary.totals.minutes, 0);
  });

  it('eliminar horas queda auditado; una tarea con horas no se elimina', async () => {
    const entry = (await api('post', '/time-entries', 'dev').send({ projectId: project.id, minutes: 15 })).body.data;
    assert.equal((await api('delete', `/time-entries/${entry.id}`, 'dev').send()).status, 204);
    assert.ok(await AuditLog.findOne({ where: { entityType: 'time_entry', entityId: entry.id, action: 'time_entry.deleted' } }));

    const blocked = await api('delete', `/tasks/${task.id}`, 'pm').send();
    assert.equal(blocked.status, 409);
    assert.ok(await Task.findByPk(task.id));
  });
});

describe('Integración de horas (19.4)', () => {
  it('el costo de las horas entra en la rentabilidad del proyecto', async () => {
    const entries = await TimeEntry.findAll({ where: { projectId: project.id } });
    const minutes = entries.reduce((n, e) => n + e.minutes, 0);
    const cents = entries.reduce((n, e) => n + (e.costAmount === null ? 0 : Math.round(Number(e.costAmount) * 100)), 0);
    const expected = `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;

    const res = await api('get', `/finance/projects/${project.id}/summary`, 'super');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const s = res.body.data;
    assert.equal(s.laborCosts.subtotal, expected);
    assert.equal(s.laborCosts.minutes, minutes);
    assert.equal(s.laborCosts.entries, entries.length);
    assert.ok(s.laborCosts.minutesWithoutCost > 0, 'hay horas de un colaborador sin costo');
    assert.equal(s.totalCosts, expected, 'sin facturas de costo: el total son las horas');
    assert.equal(s.margin, `-${expected}`);
  });

  it('cada tarea trae sus horas registradas frente a las estimadas', async () => {
    await api('post', '/time-entries', 'dev').send({ projectId: project.id, taskId: task.id, minutes: 30 });
    const minutes = await TimeEntry.sum('minutes', { where: { taskId: task.id } });
    await task.update({ estimatedHours: '0.50' });

    const detail = (await api('get', `/tasks/${task.id}`, 'dev')).body.data;
    assert.equal(detail.loggedMinutes, minutes);
    assert.equal(detail.overEstimate, minutes > 30);
    await task.update({ estimatedHours: '100.00' });
    const listed = (await api('get', `/tasks?projectId=${project.id}`, 'dev')).body.data.find((t) => t.id === task.id);
    assert.equal(listed.loggedMinutes, minutes);
    assert.equal(listed.overEstimate, false);
    const noEstimate = await Task.create({ companyId: nexoon.id, projectId: project.id, title: 'Sin estimado' });
    const plain = (await api('get', `/tasks/${noEstimate.id}`, 'dev')).body.data;
    assert.deepEqual([plain.loggedMinutes, plain.loggedHours, plain.overEstimate], [0, '0.00', null]);

    const byTask = (await api('get', `/time-entries/summary?groupBy=task&projectId=${project.id}&dateFrom=2026-01-01&dateTo=${today}`, 'pm')).body.data;
    const row = byTask.items.find((r) => r.id === task.id);
    assert.equal(row.minutes, minutes);
    assert.equal(row.estimatedHours, '100.00');
    assert.equal(row.overEstimate, false);
    assert.ok(byTask.items.some((r) => r.id === null && r.label === 'Sin tarea'));
  });

  it('"mis horas" por día y las listas para formularios', async () => {
    const mineByDay = await api('get', `/time-entries/summary?mine=true&groupBy=day&dateFrom=2026-03-01&dateTo=2026-03-31`, 'dev');
    assert.equal(mineByDay.status, 200, JSON.stringify(mineByDay.body));
    assert.deepEqual(mineByDay.body.data.items.map((d) => [d.id, d.minutes]), [['2026-03-10', 1440]]);
    assert.equal((await api('get', '/time-entries/summary?mine=true', 'pm')).status, 422, 'sin colaborador vinculado');

    const devLookups = (await api('get', '/lookups/tasks', 'dev')).body.data;
    assert.equal(devLookups.myEmployeeId, emp.dev.id);
    const p = devLookups.projects.find((x) => x.id === project.id);
    assert.deepEqual(p.team.map((e) => e.id).sort(), [emp.dev.id, emp.lead.id, emp.nocost.id].sort());
    assert.equal(p.canLogForOthers, false);
    assert.ok(!devLookups.projects.some((x) => x.id === other.id), 'solo sus proyectos');
    assert.equal(JSON.stringify(devLookups).includes('hourlyCost'), false);

    const leadProject = (await api('get', '/lookups/tasks', 'lead')).body.data.projects.find((x) => x.id === project.id);
    assert.equal(leadProject.canLogForOthers, true, 'responsable del proyecto');
    const pmLookups = (await api('get', '/lookups/tasks', 'pm')).body.data;
    assert.equal(pmLookups.myEmployeeId, null);
    assert.equal(pmLookups.projects.find((x) => x.id === project.id).canLogForOthers, true);
    assert.equal((await api('get', '/lookups/tasks', 'sales')).status, 403);
  });
});
