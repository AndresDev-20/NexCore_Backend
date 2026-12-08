'use strict';

/**
 * Recorrido completo de la Fase 21 (tarea 21.5): una tarea asignada se ve en
 * el calendario, recibe un adjunto y un comentario, avisa a quien corresponde,
 * y el recordatorio diario la recuerda el día anterior. También los conteos de
 * documentos y las listas para formularios.
 */
process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const storage = require('../src/services/storage.service');
const { runReminders } = require('../src/jobs/reminders.job');
const { sequelize, Company, Client, Document, DocumentFile, Employee, Notification, Project, ProjectMember, Task, TaskComment, AuditLog } = require('../src/api/models');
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
const PDF = Buffer.from('%PDF-1.4\n%%EOF\n');

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  today = todayIn(nexoon.timezone);
  await loginAs('project_manager', 'pm');
  await loginAs('developer', 'dev');
  await loginAs('sales', 'sales');
  const dev = await Employee.create({ companyId: nexoon.id, userId: users.dev.id, fullName: 'Dev Recorrido', position: 'Dev', employmentType: 'employee', hireDate: '2026-01-01' });
  const client = await Client.create({ companyId: nexoon.id, name: `Cliente recorrido ${suffix()}`, type: 'company', status: 'client' });
  const project = await Project.create({ companyId: nexoon.id, code: `F-${suffix()}`, name: 'Proyecto recorrido', category: 'other', currencyCode: 'COP', clientId: client.id });
  await ProjectMember.create({ companyId: nexoon.id, projectId: project.id, employeeId: dev.id, joinedAt: '2026-01-01' });
  Object.assign(ids, { dev: dev.id, client: client.id, project: project.id });
});

after(async () => {
  const docs = await Document.findAll({ where: { projectId: ids.project } });
  const files = await DocumentFile.findAll({ where: { documentId: docs.map((d) => d.id) } });
  await Promise.all(files.map((f) => storage.remove(f.storageKey)));
  await Document.destroy({ where: { id: docs.map((d) => d.id) } });
  await Notification.destroy({ where: { userId: trackedUsers.map((t) => t.user.id) } });
  await TaskComment.destroy({ where: { taskId: ids.task ?? null } });
  await Task.destroy({ where: { projectId: ids.project } });
  await ProjectMember.destroy({ where: { projectId: ids.project } });
  await Project.destroy({ where: { id: ids.project } });
  await Client.destroy({ where: { id: ids.client } });
  await Employee.destroy({ where: { id: ids.dev } });
  await AuditLog.destroy({ where: { companyId: nexoon.id, entityType: ['task', 'document'] } });
  await removeTestUsers(trackedUsers);
  await sequelize.close();
});

const api = (method, path, who) => request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);

describe('Fase 21: recorrido completo', () => {
  it('tarea → calendario → adjunto → comentario → avisos → recordatorio', async () => {
    // 1. El PM crea una tarea para mañana y se la asigna al desarrollador.
    const task = (await api('post', '/tasks', 'pm').send({ projectId: ids.project, title: 'Recorrido: integrar pagos', assigneeEmployeeId: ids.dev, dueDate: addDays(today, 1) })).body.data;
    ids.task = task.id;
    let unread = (await api('get', '/notifications/unread-count', 'dev')).body.data.unread;
    assert.equal(unread, 1, 'el desarrollador recibe el aviso de asignación');

    // 2. La tarea aparece en "mi calendario" del desarrollador.
    const mine = (await api('get', `/calendar?from=${today}&to=${addDays(today, 7)}&mine=true`, 'dev')).body.data;
    assert.ok(mine.items.some((i) => i.key === `tasks:${task.id}`));

    // 3. El PM adjunta la especificación a la tarea: queda vinculada también al proyecto.
    const attach = await api('post', '/documents', 'pm').attach('file', PDF, 'Especificación.pdf').field('category', 'technical').field('taskId', task.id);
    assert.equal(attach.status, 201, JSON.stringify(attach.body));
    assert.equal(attach.body.data.project.id, ids.project);
    // El desarrollador la ve y la descarga; Comercial (sin tareas) no.
    const devDocs = (await api('get', `/documents?taskId=${task.id}`, 'dev')).body.data;
    assert.deepEqual(devDocs.map((d) => d.id), [attach.body.data.id]);
    assert.equal((await api('get', `/documents/${attach.body.data.id}/download`, 'dev')).status, 200);
    assert.equal((await api('get', `/documents/${attach.body.data.id}`, 'sales')).status, 404);

    // 4. El desarrollador comenta: el PM (creador) recibe el aviso.
    await api('post', `/tasks/${task.id}/comments`, 'dev').send({ body: 'Leí la especificación, empiezo hoy.' });
    const pmInbox = (await api('get', '/notifications?unread=true', 'pm')).body.data;
    assert.ok(pmInbox.some((n) => n.type === 'task.commented' && n.link.id === task.id));

    // 5. El recordatorio diario avisa al desarrollador que la tarea vence mañana (una sola vez).
    await runReminders();
    await runReminders();
    const reminders = (await api('get', '/notifications', 'dev')).body.data.filter((n) => n.type === 'task.due_soon' && n.link.id === task.id);
    assert.equal(reminders.length, 1);
    assert.match(reminders[0].title, /^Vence mañana/);
    unread = (await api('get', '/notifications/unread-count', 'dev')).body.data.unread;
    assert.equal(unread, 2, 'asignación + recordatorio');
  });

  it('conteos de documentos por vínculo, según lo que cada uno ve', async () => {
    await api('post', '/documents', 'pm').attach('file', PDF, 'Acta.pdf').field('category', 'minutes').field('projectId', ids.project);
    const archived = (await api('post', '/documents', 'pm').attach('file', PDF, 'Vieja.pdf').field('category', 'minutes').field('projectId', ids.project)).body.data;
    await Document.update({ archivedAt: new Date() }, { where: { id: archived.id } });

    const pm = (await api('get', `/documents/counts?projectId=${ids.project}`, 'pm')).body.data;
    assert.deepEqual(pm, { total: 2, archived: 1, byCategory: { technical: 1, minutes: 1 } });
    const sales = (await api('get', `/documents/counts?projectId=${ids.project}`, 'sales')).body.data;
    assert.deepEqual(sales, { total: 1, archived: 1, byCategory: { minutes: 1 } }, 'Comercial no cuenta el adjunto de la tarea');
  });

  it('listas para el formulario de documentos según permisos', async () => {
    const pm = (await api('get', '/lookups/documents', 'pm')).body.data;
    assert.ok(pm.categories.includes('contract') && pm.allowedExtensions.includes('pdf') && pm.maxUploadMb === 20);
    assert.ok(pm.clients.some((c) => c.id === ids.client) && pm.projects.some((p) => p.id === ids.project));
    const dev = (await api('get', '/lookups/documents', 'dev')).body.data;
    assert.deepEqual(dev.clients, [], 'sin clients.read');
    assert.deepEqual(dev.contracts, []);
    assert.ok(dev.projects.every((p) => p.id === ids.project || p.code), 'solo sus proyectos');
    assert.ok(dev.projects.some((p) => p.id === ids.project));
  });
});
