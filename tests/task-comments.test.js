'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const { sequelize, Company, Employee, Project, ProjectMember, Task, TaskComment, AuditLog } = require('../src/api/models');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const trackedUsers = [];
const tokens = {};
const users = {};
const created = { employees: [], projects: [] };
let nexoon;
let task;

async function loginAs(roleSlug, key) {
  const entry = await createTestUser({ role: roleSlug });
  trackedUsers.push(entry);
  users[key] = entry.user;
  const res = await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password });
  tokens[key] = res.body.data.accessToken;
}

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  await loginAs('project_manager', 'pm'); // ve todo y tiene tasks.delete
  await loginAs('developer', 'dev'); // miembro del proyecto, sin tasks.delete
  await loginAs('developer', 'stranger'); // desarrollador que no es miembro
  await loginAs('sales', 'sales'); // sin tareas
  const dev = await Employee.create({ companyId: nexoon.id, userId: users.dev.id, fullName: 'Diana Dev', position: 'Dev', employmentType: 'employee', hireDate: '2026-01-01' });
  const stranger = await Employee.create({ companyId: nexoon.id, userId: users.stranger.id, fullName: 'Sergio Ajeno', position: 'Dev', employmentType: 'employee', hireDate: '2026-01-01' });
  created.employees.push(dev.id, stranger.id);
  const project = await Project.create({ companyId: nexoon.id, code: `T-${randomUUID().slice(0, 6)}`, name: 'Proyecto', category: 'other', currencyCode: 'COP' });
  created.projects.push(project.id);
  await ProjectMember.create({ companyId: nexoon.id, projectId: project.id, employeeId: dev.id, joinedAt: '2026-01-01' });
  task = await Task.create({ companyId: nexoon.id, projectId: project.id, title: 'Tarea con comentarios' });
});

after(async () => {
  await Task.destroy({ where: { projectId: created.projects } });
  await ProjectMember.destroy({ where: { projectId: created.projects } });
  await Project.destroy({ where: { id: created.projects } });
  await Employee.destroy({ where: { id: created.employees } });
  await AuditLog.destroy({ where: { companyId: nexoon.id, entityType: 'task' } });
  await removeTestUsers(trackedUsers);
  await sequelize.close();
});

const api = (method, path, who) => request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);

describe('Comentarios de tareas', () => {
  it('comenta quien ve la tarea; se listan en orden con su autor', async () => {
    const first = await api('post', `/tasks/${task.id}/comments`, 'dev').send({ body: '  Empecé con el diseño. ' });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(first.body.data.body, 'Empecé con el diseño.');
    assert.equal(first.body.data.author.id, users.dev.id);
    assert.equal(first.body.data.isMine, true);
    await api('post', `/tasks/${task.id}/comments`, 'pm').send({ body: 'Revisa el contraste.' });

    const list = await api('get', `/tasks/${task.id}/comments`, 'dev');
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.data.map((c) => c.body), ['Empecé con el diseño.', 'Revisa el contraste.']);
    assert.deepEqual(list.body.data.map((c) => c.isMine), [true, false]);

    assert.equal((await api('post', `/tasks/${task.id}/comments`, 'dev').send({ body: '   ' })).status, 422);
    assert.equal((await api('get', `/tasks/${task.id}/comments`, 'stranger')).status, 404, 'no es miembro del proyecto');
    assert.equal((await api('post', `/tasks/${task.id}/comments`, 'stranger').send({ body: 'Hola' })).status, 404);
    assert.equal((await api('get', `/tasks/${task.id}/comments`, 'sales')).status, 403);
    assert.ok(await AuditLog.findOne({ where: { entityType: 'task', entityId: task.id, action: 'task.commented' } }));
  });

  it('solo el autor edita; elimina el autor o quien tiene tasks.delete', async () => {
    const mine = (await api('post', `/tasks/${task.id}/comments`, 'dev').send({ body: 'Versión 1' })).body.data;
    const pmComment = (await api('post', `/tasks/${task.id}/comments`, 'pm').send({ body: 'Del PM' })).body.data;

    const edited = await api('patch', `/task-comments/${mine.id}`, 'dev').send({ body: 'Versión 2' });
    assert.equal(edited.status, 200);
    assert.equal(edited.body.data.body, 'Versión 2');
    assert.ok(edited.body.data.editedAt);
    assert.equal((await api('patch', `/task-comments/${mine.id}`, 'pm').send({ body: 'Intento' })).status, 403, 'solo el autor');

    assert.equal((await api('delete', `/task-comments/${pmComment.id}`, 'dev').send()).status, 403, 'no es suyo ni tiene tasks.delete');
    assert.equal((await api('delete', `/task-comments/${mine.id}`, 'pm').send()).status, 204, 'moderación con tasks.delete');
    assert.equal((await api('delete', `/task-comments/${pmComment.id}`, 'pm').send()).status, 204);
    assert.equal(await TaskComment.count({ where: { id: [mine.id, pmComment.id] } }), 0);

    const actions = (await AuditLog.findAll({ where: { entityType: 'task', entityId: task.id }, order: [['seq', 'ASC']] })).map((a) => a.action);
    assert.ok(actions.includes('task.comment_edited'));
    assert.equal(actions.filter((a) => a === 'task.comment_deleted').length, 2);
  });

  it('eliminar la tarea elimina sus comentarios', async () => {
    const extra = await Task.create({ companyId: nexoon.id, projectId: task.projectId, title: 'Temporal' });
    const comment = (await api('post', `/tasks/${extra.id}/comments`, 'pm').send({ body: 'Se irá' })).body.data;
    assert.equal((await api('delete', `/tasks/${extra.id}`, 'pm').send()).status, 204);
    assert.equal(await TaskComment.count({ where: { id: comment.id } }), 0);
    assert.equal((await api('patch', `/task-comments/${comment.id}`, 'pm').send({ body: 'x' })).status, 404);
  });
});
