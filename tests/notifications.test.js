'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const { runReminders } = require('../src/jobs/reminders.job');
const {
  sequelize, Company, Category, CalendarEvent, Client, Contract, Employee, Notification, Project, ProjectMember, Receivable, Server, Task, TaskComment, AuditLog,
} = require('../src/api/models');
const { addDays, todayIn } = require('../src/utils/dates');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const trackedUsers = [];
const tokens = {};
const users = {};
const ids = {};
let nexoon;
let today;

async function loginAs(roleSlug, key) {
  const entry = await createTestUser({ role: roleSlug });
  trackedUsers.push(entry);
  users[key] = entry.user;
  const res = await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password });
  tokens[key] = res.body.data.accessToken;
}
const suffix = () => randomUUID().slice(0, 6);
const inbox = (key, where = {}) => Notification.findAll({ where: { userId: users[key].id, ...where }, order: [['createdAt', 'ASC']] });

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  today = todayIn(nexoon.timezone);
  await loginAs('superadmin', 'super');
  await loginAs('project_manager', 'pm');
  await loginAs('developer', 'dev');
  await loginAs('finance', 'fin');
  await loginAs('sales', 'sales');
  const dev = await Employee.create({ companyId: nexoon.id, userId: users.dev.id, fullName: 'Dev Avisos', position: 'Dev', employmentType: 'employee', hireDate: '2026-01-01' });
  const noUser = await Employee.create({ companyId: nexoon.id, fullName: 'Sin usuario', position: 'Dev', employmentType: 'employee', hireDate: '2026-01-01' });
  const client = await Client.create({ companyId: nexoon.id, name: `Cliente avisos ${suffix()}`, type: 'company', status: 'client' });
  const project = await Project.create({ companyId: nexoon.id, code: `N-${suffix()}`, name: 'Proyecto avisos', category: 'other', currencyCode: 'COP' });
  await ProjectMember.bulkCreate([
    { companyId: nexoon.id, projectId: project.id, employeeId: dev.id, joinedAt: '2026-01-01' },
    { companyId: nexoon.id, projectId: project.id, employeeId: noUser.id, joinedAt: '2026-01-01' },
  ]);
  Object.assign(ids, { dev: dev.id, noUser: noUser.id, client: client.id, project: project.id });
});

after(async () => {
  await Notification.destroy({ where: { userId: trackedUsers.map((t) => t.user.id) } });
  await CalendarEvent.destroy({ where: { companyId: nexoon.id, title: { [require('sequelize').Op.like]: 'Aviso:%' } } });
  await Server.destroy({ where: { id: ids.server ?? null } });
  await Contract.destroy({ where: { id: ids.contract ?? null } });
  await Receivable.destroy({ where: { id: [ids.soon, ids.overdue].filter(Boolean) } });
  await TaskComment.destroy({ where: { companyId: nexoon.id, taskId: { [require('sequelize').Op.in]: sequelize.literal(`(SELECT id FROM tasks WHERE project_id = ${sequelize.escape(ids.project)})`) } } });
  await Task.destroy({ where: { projectId: ids.project } });
  await ProjectMember.destroy({ where: { projectId: ids.project } });
  await Project.destroy({ where: { id: ids.project } });
  await Client.destroy({ where: { id: ids.client } });
  await Employee.destroy({ where: { id: [ids.dev, ids.noUser] } });
  await AuditLog.destroy({ where: { companyId: nexoon.id, entityType: ['task', 'calendar_event'] } });
  await removeTestUsers(trackedUsers);
  await sequelize.close();
});

const api = (method, path, who) => request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);

describe('Notificaciones por acciones', () => {
  it('asignar una tarea avisa al responsable (no a quien asigna)', async () => {
    const res = await api('post', '/tasks', 'pm').send({ projectId: ids.project, title: 'Aviso: maquetar inicio', assigneeEmployeeId: ids.dev, dueDate: addDays(today, 5) });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    ids.task = res.body.data.id;
    const [n] = await inbox('dev', { linkId: ids.task });
    assert.equal(n.type, 'task.assigned');
    assert.equal(n.title, 'Te asignaron: Aviso: maquetar inicio');
    assert.equal(n.linkType, 'task');
    assert.equal(n.actorUserId, users.pm.id);
    assert.equal((await inbox('pm', { linkId: ids.task })).length, 0);

    // A un colaborador sin usuario no se avisa (y no falla); volver a asignar avisa de nuevo.
    assert.equal((await api('patch', `/tasks/${ids.task}`, 'pm').send({ assigneeEmployeeId: ids.noUser })).status, 200);
    assert.equal((await api('patch', `/tasks/${ids.task}`, 'pm').send({ assigneeEmployeeId: ids.dev })).status, 200);
    assert.equal((await inbox('dev', { linkId: ids.task, type: 'task.assigned' })).length, 2);
    // Asignarse a sí mismo no genera aviso.
    const own = (await api('post', '/tasks', 'dev').send({ projectId: ids.project, title: 'Aviso: propia', assigneeEmployeeId: ids.dev })).body.data;
    assert.equal((await inbox('dev', { linkId: own.id })).length, 0);
  });

  it('comentar avisa al responsable y a quien creó la tarea, nunca a quien comenta', async () => {
    assert.equal((await api('post', `/tasks/${ids.task}/comments`, 'dev').send({ body: 'Listo el primer boceto' })).status, 201);
    const toPm = await inbox('pm', { linkId: ids.task, type: 'task.commented' });
    assert.equal(toPm.length, 1, 'la creó el PM');
    assert.equal(toPm[0].body, 'Listo el primer boceto');
    assert.equal((await inbox('dev', { linkId: ids.task, type: 'task.commented' })).length, 0, 'comentó el responsable');

    await api('post', `/tasks/${ids.task}/comments`, 'pm').send({ body: 'x'.repeat(300) });
    const [toDev] = await inbox('dev', { linkId: ids.task, type: 'task.commented' });
    assert.equal(toDev.body.length, 158, 'resumen del comentario largo');
  });

  it('invitar a un evento avisa solo a los invitados nuevos', async () => {
    const created = await api('post', '/calendar/events', 'dev').send({ title: 'Aviso: demo', startsAt: `${addDays(today, 2)}T15:00:00Z`, location: 'Sala 1', attendeeUserIds: [users.pm.id, users.sales.id] });
    assert.equal(created.status, 201);
    const eventId = created.body.data.id;
    for (const key of ['pm', 'sales']) {
      const [n] = await inbox(key, { linkId: eventId });
      assert.equal(n.type, 'calendar.invited');
      assert.match(n.body, /Sala 1/);
    }
    await api('patch', `/calendar/events/${eventId}`, 'dev').send({ attendeeUserIds: [users.pm.id, users.sales.id, users.fin.id] });
    assert.equal((await inbox('fin', { linkId: eventId })).length, 1);
    assert.equal((await inbox('pm', { linkId: eventId })).length, 1, 'no se repite a quien ya estaba invitado');
  });

  it('la bandeja: cada uno ve y marca solo sus avisos', async () => {
    const list = await api('get', '/notifications', 'dev');
    assert.equal(list.status, 200);
    assert.ok(list.body.data.length >= 3);
    assert.equal(list.body.meta.unread, list.body.data.filter((n) => !n.isRead).length);
    const first = list.body.data[0];
    assert.ok(first.link && first.actor);

    const mine = await api('post', `/notifications/${first.id}/read`, 'dev');
    assert.equal(mine.status, 200);
    assert.equal(mine.body.data.isRead, true);
    assert.equal((await api('post', `/notifications/${first.id}/read`, 'pm')).status, 404, 'ajena');
    const unread = (await api('get', '/notifications?unread=true', 'dev')).body.data;
    assert.ok(!unread.some((n) => n.id === first.id));
    assert.ok((await api('post', '/notifications/read-all', 'dev')).body.data.updated > 0);
    assert.equal((await api('get', '/notifications/unread-count', 'dev')).body.data.unread, 0);
    assert.equal((await request(app).get('/api/v1/notifications')).status, 401);
  });
});

describe('Recordatorio diario', () => {
  it('vencimientos, tareas, contratos y renovaciones; sin repetir al correr de nuevo', async () => {
    const category = await Category.findOne({ where: { companyId: nexoon.id, type: 'income' } });
    const receivable = (dueDate, extra) =>
      Receivable.create({
        companyId: nexoon.id, clientId: ids.client, categoryId: category.id, concept: 'Aviso', issueDate: addDays(today, -30), dueDate, currencyCode: 'COP',
        subtotal: '1234567.50', total: '1234567.50', amountPaid: '0.00', status: 'issued', code: `CXC-N${suffix()}`, exchangeRate: '1.000000', totalBase: '1234567.50', ...extra,
      });
    ids.soon = (await receivable(addDays(today, 3))).id;
    ids.overdue = (await receivable(addDays(today, -2))).id;
    const due = (await Task.create({ companyId: nexoon.id, projectId: ids.project, title: 'Aviso: entregar mañana', assigneeEmployeeId: ids.dev, dueDate: addDays(today, 1) })).id;
    ids.contract = (
      await Contract.create({ companyId: nexoon.id, code: `CTR-N${suffix()}`, clientId: ids.client, title: 'Soporte', type: 'support', status: 'active', startDate: '2026-01-01', endDate: addDays(today, 20), noticeDays: 15, ownerUserId: users.sales.id })
    ).id;
    ids.server = (await Server.create({ companyId: nexoon.id, name: `aviso-${suffix()}`, kind: 'vps', status: 'active', renewsOn: addDays(today, 10) })).id;

    await runReminders();

    const [soon] = await inbox('fin', { linkId: ids.soon });
    assert.equal(soon.type, 'finance.due_soon');
    assert.match(soon.body, /saldo COP 1\.234\.567,50/);
    assert.equal((await inbox('fin', { linkId: ids.overdue }))[0].type, 'finance.overdue');
    assert.equal((await inbox('pm', { linkId: ids.soon })).length, 0, 'sin finance.read no recibe');
    assert.equal((await inbox('super', { linkId: ids.soon })).length, 1, 'el superadministrador sí');

    assert.match((await inbox('dev', { linkId: due }))[0].title, /^Vence mañana/);
    const contract = await inbox('sales', { linkId: ids.contract });
    assert.deepEqual(contract.map((n) => n.type).sort(), ['contract.ending', 'contract.notice'], 'a su responsable: fin y aviso (fin − 15 días = dentro de 5)');
    assert.equal((await inbox('super', { linkId: ids.server }))[0].type, 'infrastructure.renewal');
    assert.equal((await inbox('pm', { linkId: ids.server })).length, 0, 'sin infrastructure.manage');

    const before = await Notification.count({ where: { userId: trackedUsers.map((t) => t.user.id) } });
    await runReminders();
    await runReminders();
    assert.equal(await Notification.count({ where: { userId: trackedUsers.map((t) => t.user.id) } }), before, 'correrlo de nuevo no repite avisos');
  });

  it('borra los avisos leídos antiguos', async () => {
    const old = await Notification.create({ companyId: nexoon.id, userId: users.dev.id, type: 'test', title: 'Viejo', readAt: new Date(Date.now() - 100 * 86_400_000) });
    const unreadOld = await Notification.create({ companyId: nexoon.id, userId: users.dev.id, type: 'test', title: 'Viejo sin leer' });
    const result = await runReminders();
    assert.ok(result.purged >= 1);
    assert.equal(await Notification.count({ where: { id: old.id } }), 0);
    assert.equal(await Notification.count({ where: { id: unreadOld.id } }), 1, 'los no leídos se conservan');
  });
});
