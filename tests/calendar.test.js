'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const {
  sequelize, Company, Category, CalendarEvent, Client, ClientActivity, Contract, Employee, Project, ProjectMember, ProjectMilestone, Receivable, Server, Task, User, AuditLog,
} = require('../src/api/models');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const trackedUsers = [];
const tokens = {};
const users = {};
const ids = {};
let nexoon;

async function loginAs(roleSlug, key) {
  const entry = await createTestUser({ role: roleSlug });
  trackedUsers.push(entry);
  users[key] = entry.user;
  const res = await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password });
  tokens[key] = res.body.data.accessToken;
}
const suffix = () => randomUUID().slice(0, 6);

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  await loginAs('superadmin', 'super');
  await loginAs('project_manager', 'pm'); // tareas, proyectos (todos), clientes, contratos, infraestructura; sin finanzas
  await loginAs('developer', 'dev'); // tareas y proyectos (los suyos), infraestructura; sin clientes ni finanzas
  await loginAs('finance', 'fin'); // finanzas, clientes, contratos, infraestructura; sin tareas
  await loginAs('sales', 'sales'); // clientes, contratos, proyectos (todos); sin tareas ni finanzas
  const dev = await Employee.create({ companyId: nexoon.id, userId: users.dev.id, fullName: 'Dev Calendario', position: 'Dev', employmentType: 'employee', hireDate: '2026-01-01' });
  const client = await Client.create({ companyId: nexoon.id, name: `Cliente cal ${suffix()}`, type: 'company', status: 'client' });
  const project = await Project.create({ companyId: nexoon.id, code: `C-${suffix()}`, name: 'Proyecto cal', category: 'other', currencyCode: 'COP', clientId: client.id });
  const hidden = await Project.create({ companyId: nexoon.id, code: `C-${suffix()}`, name: 'Proyecto ajeno', category: 'other', currencyCode: 'COP' });
  await ProjectMember.create({ companyId: nexoon.id, projectId: project.id, employeeId: dev.id, joinedAt: '2026-01-01' });
  Object.assign(ids, { dev: dev.id, client: client.id, project: project.id, hidden: hidden.id });

  ids.myTask = (await Task.create({ companyId: nexoon.id, projectId: project.id, title: 'Cal: mi tarea', dueDate: '2027-02-10', assigneeEmployeeId: dev.id })).id;
  ids.otherTask = (await Task.create({ companyId: nexoon.id, projectId: project.id, title: 'Cal: tarea sin asignar', dueDate: '2027-02-11' })).id;
  ids.hiddenTask = (await Task.create({ companyId: nexoon.id, projectId: hidden.id, title: 'Cal: tarea ajena', dueDate: '2027-02-10' })).id;
  ids.milestone = (await ProjectMilestone.create({ companyId: nexoon.id, projectId: project.id, title: 'Cal: entrega beta', dueDate: '2027-02-12' })).id;
  const category = await Category.findOne({ where: { companyId: nexoon.id, type: 'income' } });
  ids.receivable = (
    await Receivable.create({
      companyId: nexoon.id, clientId: client.id, categoryId: category.id, concept: 'Cal: cuota', issueDate: '2027-01-15', dueDate: '2027-02-15', currencyCode: 'COP',
      subtotal: '1500.00', total: '1500.00', amountPaid: '500.00', status: 'partially_paid', code: `CXC-C${suffix()}`, exchangeRate: '1.000000', totalBase: '1500.00',
    })
  ).id;
  ids.contract = (
    await Contract.create({ companyId: nexoon.id, code: `CTR-C${suffix()}`, clientId: client.id, title: 'Cal: soporte', type: 'support', status: 'active', startDate: '2026-03-01', endDate: '2027-02-28', noticeDays: 10 })
  ).id;
  ids.server = (await Server.create({ companyId: nexoon.id, name: `cal-${suffix()}`, kind: 'vps', status: 'active', renewsOn: '2027-02-20' })).id;
  ids.activity = (
    await ClientActivity.create({ companyId: nexoon.id, clientId: client.id, type: 'call', subject: 'Cal: llamada de seguimiento', scheduledAt: new Date('2027-02-05T15:00:00Z'), assignedUserId: users.sales.id, createdByUserId: users.sales.id })
  ).id;
});

after(async () => {
  await CalendarEvent.destroy({ where: { companyId: nexoon.id, title: { [require('sequelize').Op.like]: 'Cal:%' } } });
  await ClientActivity.destroy({ where: { id: ids.activity } });
  await Server.destroy({ where: { id: ids.server } });
  await Contract.destroy({ where: { id: ids.contract } });
  await Receivable.destroy({ where: { id: ids.receivable } });
  await ProjectMilestone.destroy({ where: { id: ids.milestone } });
  await Task.destroy({ where: { projectId: [ids.project, ids.hidden] } });
  await ProjectMember.destroy({ where: { projectId: [ids.project, ids.hidden] } });
  await Project.destroy({ where: { id: [ids.project, ids.hidden] } });
  await Client.destroy({ where: { id: ids.client } });
  await Employee.destroy({ where: { id: ids.dev } });
  await AuditLog.destroy({ where: { companyId: nexoon.id, entityType: 'calendar_event' } });
  await removeTestUsers(trackedUsers);
  await sequelize.close();
});

const api = (method, path, who) => request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);
const feed = async (who, query = 'from=2027-02-01&to=2027-02-28') => {
  const res = await api('get', `/calendar?${query}`, who);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.data;
};
const keys = (data) => data.items.map((i) => i.key);

describe('Calendario: eventos propios', () => {
  it('privado: lo ven el creador y sus invitados; solo el creador edita y cancela', async () => {
    const created = await api('post', '/calendar/events', 'dev').send({
      title: 'Cal: revisión de avance', type: 'meeting', startsAt: '2027-02-08T14:00:00Z', endsAt: '2027-02-08T15:00:00Z',
      location: 'Meet', projectId: ids.project, attendeeUserIds: [users.pm.id, users.dev.id],
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const event = created.body.data;
    assert.deepEqual(event.attendees.map((a) => a.id), [users.pm.id], 'el creador no se invita a sí mismo');
    assert.equal(event.canEdit, true);
    ids.event = event.id;

    assert.equal((await api('get', `/calendar/events/${event.id}`, 'pm')).body.data.canEdit, false, 'el invitado lo ve, no lo edita');
    assert.equal((await api('get', `/calendar/events/${event.id}`, 'sales')).status, 404, 'privado');
    assert.equal((await api('patch', `/calendar/events/${event.id}`, 'pm').send({ title: 'Cal: otro' })).status, 403);

    const edited = await api('patch', `/calendar/events/${event.id}`, 'dev').send({ attendeeUserIds: [users.sales.id], visibility: 'private' });
    assert.equal(edited.status, 200);
    assert.deepEqual(edited.body.data.attendees.map((a) => a.id), [users.sales.id]);
    assert.equal((await api('get', `/calendar/events/${event.id}`, 'pm')).status, 404, 'ya no está invitado');
    assert.equal((await api('get', `/calendar/events/${event.id}`, 'super')).status, 200, 'el superadministrador ve todos');

    const company = (await api('post', '/calendar/events', 'pm').send({ title: 'Cal: cierre de mes', type: 'reminder', visibility: 'company', allDay: true, startDate: '2027-02-26' })).body.data;
    assert.equal((await api('get', `/calendar/events/${company.id}`, 'fin')).status, 200, 'de empresa: lo ve todo el que ve el calendario');

    const actions = (await AuditLog.findAll({ where: { entityType: 'calendar_event', entityId: event.id }, order: [['seq', 'ASC']] })).map((a) => a.action);
    assert.deepEqual(actions, ['calendar_event.created', 'calendar_event.updated']);
  });

  it('valida fechas, zona horaria, vínculos e invitados', async () => {
    const post = (body, who = 'pm') => api('post', '/calendar/events', who).send({ title: 'Cal: inválido', ...body });
    assert.equal((await post({ allDay: true })).status, 422, 'todo el día sin fecha');
    assert.equal((await post({ allDay: true, startDate: '2027-02-10', endDate: '2027-02-09' })).status, 422, 'fin antes del inicio');
    assert.equal((await post({ startsAt: '2027-02-10T10:00:00' })).status, 422, 'instante sin zona');
    assert.equal((await post({ startsAt: '2027-02-10T10:00:00Z', endsAt: '2027-02-10T09:00:00Z' })).status, 422);
    assert.equal((await post({ startsAt: '2027-02-10T10:00:00Z', clientId: ids.client }, 'dev')).status, 422, 'el desarrollador no ve clientes');
    assert.equal((await post({ startsAt: '2027-02-10T10:00:00Z', projectId: ids.hidden }, 'dev')).status, 422, 'proyecto que no ve');
    await User.update({ status: 'inactive' }, { where: { id: users.fin.id } });
    assert.equal((await post({ startsAt: '2027-02-10T10:00:00Z', attendeeUserIds: [users.fin.id] })).status, 422, 'invitado inactivo');
    await User.update({ status: 'active' }, { where: { id: users.fin.id } });
  });
});

describe('Calendario: vista unificada', () => {
  it('cada uno ve las fuentes de sus módulos y solo lo de sus proyectos', async () => {
    const dev = await feed('dev');
    assert.ok(dev.available.includes('tasks') && !dev.available.includes('receivables') && !dev.available.includes('activities'));
    assert.ok(keys(dev).includes(`tasks:${ids.myTask}`) && keys(dev).includes(`tasks:${ids.otherTask}`));
    assert.ok(!keys(dev).includes(`tasks:${ids.hiddenTask}`), 'tarea de un proyecto que no ve');
    assert.ok(keys(dev).includes(`milestones:${ids.milestone}`));
    assert.ok(keys(dev).includes(`renewals:${ids.server}`));
    assert.ok(keys(dev).includes(`events:${ids.event}`), 'su evento');

    const fin = await feed('fin');
    const receivable = fin.items.find((i) => i.key === `receivables:${ids.receivable}`);
    assert.equal(receivable.date, '2027-02-15');
    assert.equal(receivable.meta.balance, '1000.00', 'saldo = total − pagado');
    assert.ok(!fin.available.includes('tasks'));
    assert.ok(keys(fin).includes(`contracts:${ids.contract}:end`) && keys(fin).includes(`contracts:${ids.contract}:notice`));
    assert.equal(fin.items.find((i) => i.key === `contracts:${ids.contract}:notice`).date, '2027-02-18', 'aviso = fin − 10 días');

    const pm = await feed('pm');
    assert.ok(!keys(pm).includes(`receivables:${ids.receivable}`), 'sin finanzas');
    assert.ok(keys(pm).includes(`tasks:${ids.hiddenTask}`), 've todos los proyectos');
    const call = pm.items.find((i) => i.key === `activities:${ids.activity}`);
    assert.equal(call.allDay, false);
    assert.equal(call.date, '2027-02-05');

    const sales = await feed('sales');
    assert.ok(!sales.available.includes('tasks') && keys(sales).includes(`events:${ids.event}`), 'invitado al evento');

    // Orden por fecha.
    const dates = pm.items.map((i) => i.date);
    assert.deepEqual([...dates].sort(), dates);
  });

  it('mine deja solo lo propio y sources limita las fuentes', async () => {
    const mine = await feed('dev', 'from=2027-02-01&to=2027-02-28&mine=true');
    assert.ok(keys(mine).includes(`tasks:${ids.myTask}`));
    assert.ok(!keys(mine).includes(`tasks:${ids.otherTask}`), 'tarea no asignada a él');
    assert.ok(!mine.sources.includes('milestones') && !mine.sources.includes('renewals'));
    const salesMine = await feed('sales', 'from=2027-02-01&to=2027-02-28&mine=true');
    assert.ok(keys(salesMine).includes(`activities:${ids.activity}`));

    const onlyRenewals = await feed('pm', 'from=2027-02-01&to=2027-02-28&sources=renewals');
    assert.deepEqual([...new Set(onlyRenewals.items.map((i) => i.source))], ['renewals']);
    const forbidden = await feed('dev', 'from=2027-02-01&to=2027-02-28&sources=receivables');
    assert.equal(forbidden.items.length, 0, 'pedir una fuente sin permiso no la muestra');
  });

  it('los eventos con hora se ubican en el día local de la empresa; cancelados no aparecen; límites del rango', async () => {
    // 03:00 UTC del 1 de febrero = 22:00 del 31 de enero en Bogotá.
    const night = (await api('post', '/calendar/events', 'pm').send({ title: 'Cal: llamada nocturna', startsAt: '2027-02-01T03:00:00Z', visibility: 'company' })).body.data;
    assert.ok(!keys(await feed('pm')).includes(`events:${night.id}`));
    const jan = await feed('pm', 'from=2027-01-31&to=2027-01-31');
    assert.equal(jan.items.find((i) => i.key === `events:${night.id}`).date, '2027-01-31');

    assert.equal((await api('post', `/calendar/events/${night.id}/cancel`, 'pm')).status, 200);
    assert.ok(!keys(await feed('pm', 'from=2027-01-31&to=2027-01-31')).includes(`events:${night.id}`));
    assert.equal((await api('post', `/calendar/events/${night.id}/cancel`, 'pm')).status, 409);
    assert.equal((await api('patch', `/calendar/events/${night.id}`, 'pm').send({ title: 'Cal: reabrir' })).status, 409);

    assert.equal((await api('get', '/calendar?from=2027-01-01&to=2027-06-01', 'pm')).status, 422, 'más de 93 días');
    assert.equal((await api('get', '/calendar?from=2027-02-10&to=2027-02-01', 'pm')).status, 422);
    assert.equal((await api('get', '/calendar?from=2027-02-01', 'pm')).status, 422, 'falta to');
  });
});
