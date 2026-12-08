'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const config = require('../src/config/env');
const { sequelize, Company, AuditLog, RefreshToken, User } = require('../src/api/models');
const { todayIn, addDays, startOfDayIn } = require('../src/utils/dates');
const { createTestUser, removeTestUsers, getRefreshCookie, TEST_PASSWORD } = require('./helpers/users');

const trackedUsers = [];
const tokens = {};
const users = {};
let nexoon;
let today;

async function newUser(role, extra = {}) {
  const entry = await createTestUser({ role, ...extra });
  trackedUsers.push(entry);
  return entry.user;
}

async function loginAs(role, key) {
  const user = await newUser(role);
  users[key] = user;
  const res = await request(app).post('/api/v1/auth/login').send({ identifier: user.username, password: TEST_PASSWORD });
  tokens[key] = res.body.data.accessToken;
}

const login = (user, password = TEST_PASSWORD) => request(app).post('/api/v1/auth/login').send({ identifier: user.username, password });
const api = (verb, path, who = 'admin') => request(app)[verb](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);
const eventsOf = (user) => AuditLog.findAll({ where: { userId: user.id, entityType: 'user', entityId: user.id }, order: [[sequelize.col('seq'), 'ASC']] });
const actions = async (user) => (await eventsOf(user)).map((e) => e.action);

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  today = todayIn(nexoon.timezone);
  await loginAs('admin', 'admin');
  await loginAs('project_manager', 'pm');
  await loginAs('developer', 'developer');
  await loginAs('finance', 'finance');
});

after(async () => {
  await AuditLog.destroy({ where: { companyId: nexoon.id, [require('sequelize').Op.or]: [{ entityType: ['user', 'project', 'task', 'audit_test'] }, { action: 'report.exported' }] } });
  await removeTestUsers(trackedUsers);
  await sequelize.close();
});

describe('Auditoría: eventos de seguridad', () => {
  it('inicio de sesión correcto y fallido, con IP y número de intento; un usuario inexistente no se registra', async () => {
    const user = await newUser('developer');
    assert.equal((await login(user, 'Incorrecta123')).status, 401);
    assert.equal((await login(user)).status, 200);
    const events = await eventsOf(user);
    assert.deepEqual(events.map((e) => e.action), ['auth.login_failed', 'auth.login_succeeded']);
    assert.deepEqual(events[0].newValues, { attempt: 1 });
    assert.ok(events[1].ip, 'guarda la IP');
    assert.equal(events[1].companyId, nexoon.id);

    const before = await AuditLog.count({ where: { action: 'auth.login_failed' } });
    await request(app).post('/api/v1/auth/login').send({ identifier: `noexiste_${randomUUID().slice(0, 6)}`, password: 'Algo12345' });
    assert.equal(await AuditLog.count({ where: { action: 'auth.login_failed' } }), before);
  });

  it('al agotar los intentos: bloqueo; con la cuenta bloqueada: intento bloqueado; usuario desactivado: rechazado', async () => {
    const user = await newUser('developer');
    for (let i = 0; i < config.auth.maxFailedAttempts; i += 1) await login(user, 'Incorrecta123');
    assert.equal((await login(user)).status, 423);
    const list = await actions(user);
    assert.equal(list.filter((a) => a === 'auth.login_failed').length, config.auth.maxFailedAttempts);
    assert.deepEqual(list.slice(-2), ['auth.account_locked', 'auth.login_blocked']);

    const inactive = await newUser('developer', { status: 'inactive' });
    assert.equal((await login(inactive)).status, 403);
    const [denied] = await eventsOf(inactive);
    assert.deepEqual([denied.action, denied.newValues], ['auth.login_denied', { reason: 'ACCOUNT_DISABLED' }]);
  });

  it('cierre de sesión (una sola vez), cambio de contraseña y sesión reutilizada', async () => {
    const user = await newUser('developer');
    const first = await login(user);
    const cookie = getRefreshCookie(first).raw;
    await request(app).post('/api/v1/auth/logout').set('Cookie', cookie);
    await request(app).post('/api/v1/auth/logout').set('Cookie', cookie);
    assert.equal((await actions(user)).filter((a) => a === 'auth.logout').length, 1);

    const second = await login(user);
    const changed = await request(app)
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${second.body.data.accessToken}`)
      .send({ currentPassword: TEST_PASSWORD, newPassword: 'NuevaClave2026!' });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.ok((await actions(user)).includes('auth.password_changed'));

    // Se renueva la sesión y luego se vuelve a usar el token viejo (pasado el margen de carrera): posible robo.
    const third = await login(user, 'NuevaClave2026!');
    const oldCookie = getRefreshCookie(third).raw;
    const refreshed = await request(app).post('/api/v1/auth/refresh').set('Cookie', oldCookie);
    assert.equal(refreshed.status, 200);
    await RefreshToken.update({ revokedAt: new Date(Date.now() - 60_000) }, { where: { userId: user.id, revokedReason: 'rotated' } });
    assert.equal((await request(app).post('/api/v1/auth/refresh').set('Cookie', oldCookie)).status, 401);
    assert.equal((await actions(user)).at(-1), 'auth.session_reuse_detected');
  });
});

describe('Auditoría: consulta avanzada', () => {
  it('categoría seguridad o datos, varios tipos a la vez y días completos en la zona de la empresa', async () => {
    const tag = randomUUID().slice(0, 8);
    const midnight = startOfDayIn(today, nexoon.timezone).getTime();
    await AuditLog.bulkCreate([
      { companyId: nexoon.id, userId: users.admin.id, action: 'audit_test.created', entityType: 'audit_test', entityId: `${tag}-a`, createdAt: new Date(midnight + 23.5 * 3_600_000) },
      { companyId: nexoon.id, userId: users.admin.id, action: 'audit_test.created', entityType: 'audit_test', entityId: `${tag}-b`, createdAt: new Date(midnight + 24.5 * 3_600_000) },
    ]);
    const list = async (query) => {
      const res = await api('get', `/audit-logs?limit=100&${query}`);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      return res.body.data;
    };
    const day = await list(`entityType=audit_test&from=${today}&to=${today}`);
    assert.deepEqual(day.map((r) => r.entityId), [`${tag}-a`], 'las 11:30 p. m. son del día; las 12:30 a. m. del siguiente, no');
    assert.equal((await list(`entityType=audit_test&from=${addDays(today, 1)}&to=${addDays(today, 1)}`)).filter((r) => r.entityId.startsWith(tag)).length, 1);

    const security = await list('category=security');
    assert.ok(security.length > 0 && security.every((r) => r.action.startsWith('auth.') || r.action === 'user.password_reset'));
    assert.ok((await list('category=data')).every((r) => !r.action.startsWith('auth.')));
    const both = await list(`entityTypes=audit_test,user&userId=${users.admin.id}`);
    assert.ok(both.some((r) => r.entityType === 'audit_test') && both.every((r) => ['audit_test', 'user'].includes(r.entityType)));
    assert.equal((await api('get', '/audit-logs?category=otra')).status, 422);
    assert.equal((await api('get', '/audit-logs?entityTypes=Mal-Tipo')).status, 422);
  });

  it('historial de un registro: audit.read o el permiso de su módulo; los tipos con alcance por persona exigen audit.read', async () => {
    const projectId = randomUUID();
    const taskId = randomUUID();
    await AuditLog.bulkCreate([
      { companyId: nexoon.id, userId: users.admin.id, action: 'project.created', entityType: 'project', entityId: projectId, newValues: { name: 'P', developmentPrice: '1000.00' } },
      { companyId: nexoon.id, userId: users.admin.id, action: 'project.updated', entityType: 'project', entityId: projectId, oldValues: { name: 'P' }, newValues: { name: 'Q' } },
      { companyId: nexoon.id, userId: users.admin.id, action: 'task.created', entityType: 'task', entityId: taskId, newValues: { title: 'T' } },
    ]);
    const history = (who, type, id) => api('get', `/audit-logs/history/${type}/${id}`, who);

    const admin = await history('admin', 'project', projectId);
    assert.equal(admin.status, 200);
    assert.deepEqual(admin.body.data.rows.map((r) => r.action), ['project.updated', 'project.created'], 'del más reciente al más antiguo');
    assert.equal(admin.body.data.truncated, false);

    const pm = await history('pm', 'project', projectId); // projects.read_all, sin audit.read ni projects.financial
    assert.equal(pm.status, 200);
    assert.equal(pm.body.data.rows[1].newValues.developmentPrice, '•••', 'el precio sigue oculto sin projects.financial');
    assert.equal((await history('pm', 'task', taskId)).status, 403, 'tareas: solo con audit.read');
    assert.equal((await history('developer', 'project', projectId)).status, 403);
    assert.equal((await history('admin', 'task', taskId)).status, 200);
    assert.equal((await history('admin', 'Mal', 'x')).status, 422);
  });
});

describe('Auditoría: reporte exportable', () => {
  it('con audit.read: por usuario (inicios, intentos fallidos), por acción y evento por evento, sin valores', async () => {
    assert.ok((await api('get', '/reports')).body.data.some((r) => r.key === 'audit-log' && r.category === 'control'));
    assert.equal((await api('get', '/reports/audit-log', 'finance')).status, 403);

    const user = await newUser('developer');
    await login(user, 'Incorrecta123');
    await login(user);
    const byUser = await api('get', `/reports/audit-log?userId=${user.id}`);
    assert.equal(byUser.status, 200, JSON.stringify(byUser.body));
    const [row] = byUser.body.data.rows;
    assert.deepEqual([row.group, row.logins, row.failedLogins, row.changes], [user.fullName, 1, 1, 0]);

    const entries = (await api('get', `/reports/audit-log?userId=${user.id}&groupBy=entry`)).body.data;
    assert.deepEqual(entries.rows.map((r) => r.group), ['Inició sesión', 'Intento de inicio de sesión fallido']);
    assert.match(entries.rows[0].when, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    assert.ok(entries.rows.every((r) => !('newValues' in r) && !('oldValues' in r)));

    const byAction = (await api('get', '/reports/audit-log?groupBy=action')).body.data;
    assert.ok(byAction.rows.some((r) => r.group === 'Inició sesión' && r.module === 'Usuarios'));

    const file = await api('get', `/reports/audit-log/export?format=xlsx&userId=${user.id}`);
    assert.equal(file.status, 200);
  });
});
