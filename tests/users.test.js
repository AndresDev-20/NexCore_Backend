'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const { sequelize, Company, Role, User, UserRole, RefreshToken, AuditLog } = require('../src/api/models');
const userService = require('../src/services/user.service');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const tracked = []; // { user } a eliminar al final
const tokens = {};
const actors = {};
let roles = {};
let nexoon;

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  const all = await Role.findAll({ where: { companyId: nexoon.id } });
  roles = Object.fromEntries(all.map((role) => [role.slug, role.id]));

  for (const role of ['superadmin', 'admin', 'developer']) {
    const entry = await createTestUser({ role });
    tracked.push(entry);
    actors[role] = entry.user;
    tokens[role] = await login(entry.user.username, entry.password);
  }
});

after(async () => {
  await AuditLog.destroy({ where: { companyId: nexoon.id } });
  await removeTestUsers(tracked);
  await sequelize.close();
});

async function login(identifier, password) {
  const res = await request(app).post('/api/v1/auth/login').send({ identifier, password });
  return res.body.data?.accessToken;
}

const api = (method, path, role = 'admin') =>
  request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[role]}`);

const unique = (prefix) => `${prefix}.${randomUUID().slice(0, 6)}`;

/** Crea por API y registra el usuario para limpiarlo al final. */
async function createViaApi(body, role = 'admin') {
  const res = await api('post', '/users', role).send(body);
  if (res.status === 201) tracked.push({ user: { id: res.body.data.user.id } });
  return res;
}

/* ------------------------------------------------------------------ */

describe('Tarea 7.1 — listar usuarios', () => {
  it('lista paginada con roles y sin datos sensibles', async () => {
    const res = await api('get', '/users?limit=5');

    assert.equal(res.status, 200);
    assert.ok(res.body.data.length >= 1);
    assert.equal(res.body.meta.limit, 5);
    const first = res.body.data[0];
    assert.ok(Array.isArray(first.roles));
    assert.equal(first.passwordHash, undefined);
    assert.equal(first.failedLoginAttempts, undefined);
  });

  it('busca por nombre, usuario o correo y filtra por rol y estado', async () => {
    const byName = await api('get', `/users?search=${encodeURIComponent(actors.developer.username)}`);
    assert.deepEqual(byName.body.data.map((u) => u.id), [actors.developer.id]);

    const byRole = await api('get', '/users?role=developer&status=active');
    assert.ok(byRole.body.data.every((u) => u.roles.some((r) => r.slug === 'developer')));
    assert.ok(byRole.body.data.some((u) => u.id === actors.developer.id));
  });

  it('sin users.read responde 403', async () => {
    assert.equal((await api('get', '/users', 'developer')).status, 403);
  });
});

/* ------------------------------------------------------------------ */

describe('Tarea 7.1 — crear usuarios', () => {
  it('crea con contraseña temporal (una vez), cambio obligatorio y auditoría sin contraseña', async () => {
    const username = unique('nuevo');
    const res = await createViaApi({
      fullName: '  Laura   Gómez ',
      username: username.toUpperCase(),
      email: `${username}@nexcore.test`,
      roleIds: [roles.developer],
    });

    assert.equal(res.status, 201);
    assert.equal(res.headers['cache-control'], 'no-store');
    const { user, temporaryPassword } = res.body.data;
    assert.equal(user.fullName, 'Laura Gómez');
    assert.equal(user.username, username);
    assert.equal(user.mustChangePassword, true);
    assert.deepEqual(user.roles.map((r) => r.slug), ['developer']);
    assert.match(temporaryPassword, /^[A-Za-z2-9]{12}$/);

    // La contraseña temporal sirve para entrar y obliga a cambiarla.
    const loginRes = await request(app).post('/api/v1/auth/login').send({ identifier: username, password: temporaryPassword });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.body.data.user.mustChangePassword, true);

    const log = await AuditLog.findOne({ where: { action: 'user.created', entityId: user.id } });
    assert.deepEqual(log.newValues.roles, ['developer']);
    assert.ok(!JSON.stringify(log.newValues).includes(temporaryPassword));
  });

  it('no repite usuario ni correo (409 con el campo)', async () => {
    const res = await createViaApi({ fullName: 'Duplicado', username: actors.developer.username, roleIds: [roles.developer] });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.details[0].field, 'username');
  });

  it('valida datos y exige al menos un rol de la empresa', async () => {
    const noRoles = await createViaApi({ fullName: 'Sin rol', username: unique('sinrol'), roleIds: [] });
    assert.equal(noRoles.status, 422);

    const foreignRole = await createViaApi({ fullName: 'Rol ajeno', username: unique('ajeno'), roleIds: [randomUUID()] });
    assert.equal(foreignRole.status, 422);

    const badUsername = await createViaApi({ fullName: 'Malo', username: 'con espacios', roleIds: [roles.developer] });
    assert.equal(badUsername.status, 422);
  });

  it('el administrador no puede crear superadministradores; el superadministrador sí', async () => {
    const byAdmin = await createViaApi({ fullName: 'Intento', username: unique('super'), roleIds: [roles.superadmin] });
    assert.equal(byAdmin.status, 403);

    const bySuper = await createViaApi(
      { fullName: 'Otro dueño', username: unique('super'), roleIds: [roles.superadmin] },
      'superadmin'
    );
    assert.equal(bySuper.status, 201);
  });

  it('crear exige users.create', async () => {
    const res = await createViaApi({ fullName: 'X', username: unique('x'), roleIds: [roles.developer] }, 'developer');
    assert.equal(res.status, 403);
  });
});

/* ------------------------------------------------------------------ */

describe('Tarea 7.1 — editar usuarios', () => {
  it('cambia nombre y roles, y audita los roles antes/después', async () => {
    const created = await createViaApi({ fullName: 'Pedro Pérez', username: unique('pedro'), roleIds: [roles.developer] });
    const { id } = created.body.data.user;

    const res = await api('patch', `/users/${id}`).send({ fullName: 'Pedro Pérez R.', roleIds: [roles.developer, roles.project_manager] });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.roles.map((r) => r.slug).sort(), ['developer', 'project_manager']);

    const log = await AuditLog.findOne({ where: { action: 'user.updated', entityId: id } });
    assert.deepEqual(log.oldValues.roles, ['developer']);
    assert.deepEqual(log.newValues.roles, ['developer', 'project_manager']);
  });

  it('el administrador no puede modificar a un superadministrador ni asignar ese rol', async () => {
    const editSuper = await api('patch', `/users/${actors.superadmin.id}`).send({ fullName: 'Hackeado' });
    assert.equal(editSuper.status, 403);

    const promote = await api('patch', `/users/${actors.developer.id}`).send({ roleIds: [roles.superadmin] });
    assert.equal(promote.status, 403);
  });

  it('nadie se desactiva a sí mismo ni se quita su propio rol de superadministrador', async () => {
    const selfDeactivate = await api('patch', `/users/${actors.admin.id}`).send({ status: 'inactive' });
    assert.equal(selfDeactivate.status, 409);

    const selfDemote = await api('patch', `/users/${actors.superadmin.id}`, 'superadmin').send({ roleIds: [roles.admin] });
    assert.equal(selfDemote.status, 409);
    assert.match(selfDemote.body.error.message, /tu propio rol/);
  });

  it('desactivar cierra sus sesiones y su token deja de servir de inmediato', async () => {
    const created = await createViaApi({ fullName: 'Temporal', username: unique('temp'), roleIds: [roles.developer] });
    const { user, temporaryPassword } = created.body.data;
    const token = await login(user.username, temporaryPassword);

    const res = await api('patch', `/users/${user.id}`).send({ status: 'inactive' });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.status, 'inactive');

    assert.equal(await RefreshToken.count({ where: { userId: user.id, revokedAt: null } }), 0);
    const me = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
    assert.equal(me.status, 403);
    assert.equal(me.body.error.code, 'ACCOUNT_DISABLED');
  });

  it('un PATCH sin cambios no audita', async () => {
    const before = await AuditLog.count({ where: { entityId: actors.developer.id } });
    await api('patch', `/users/${actors.developer.id}`).send({ fullName: actors.developer.fullName });
    assert.equal(await AuditLog.count({ where: { entityId: actors.developer.id } }), before);
  });

  it('no permite tocar usuarios de otra empresa (404)', async () => {
    const other = await Company.create({ name: 'Otra', slug: `otra-${randomUUID().slice(0, 8)}` });
    const foreign = await User.create({
      companyId: other.id,
      fullName: 'Ajeno',
      username: unique('ajeno'),
      passwordHash: 'x'.repeat(60),
    });

    assert.equal((await api('get', `/users/${foreign.id}`)).status, 404);
    assert.equal((await api('patch', `/users/${foreign.id}`).send({ fullName: 'Mío' })).status, 404);

    await foreign.destroy({ force: true });
    await other.destroy();
  });
});

/* ------------------------------------------------------------------ */

describe('Tarea 7.1 — restablecer contraseña', () => {
  it('genera una temporal nueva, invalida la anterior, desbloquea y cierra sesiones', async () => {
    const created = await createViaApi({ fullName: 'Olvidadizo', username: unique('olvido'), roleIds: [roles.developer] });
    const { user, temporaryPassword: first } = created.body.data;
    await login(user.username, first);
    await User.update({ lockedUntil: new Date(Date.now() + 600_000) }, { where: { id: user.id } });

    const res = await api('post', `/users/${user.id}/reset-password`);
    assert.equal(res.status, 200);
    const second = res.body.data.temporaryPassword;
    assert.notEqual(second, first);
    assert.equal(res.body.data.user.isLocked, false);

    assert.equal(await RefreshToken.count({ where: { userId: user.id, revokedAt: null } }), 0);
    const oldLogin = await request(app).post('/api/v1/auth/login').send({ identifier: user.username, password: first });
    assert.equal(oldLogin.status, 401);
    const newLogin = await request(app).post('/api/v1/auth/login').send({ identifier: user.username, password: second });
    assert.equal(newLogin.status, 200);
    assert.equal(newLogin.body.data.user.mustChangePassword, true);

    assert.ok(await AuditLog.findOne({ where: { action: 'user.password_reset', entityId: user.id } }));
  });

  it('no se restablece la propia; el administrador no restablece a un superadministrador', async () => {
    const self = await api('post', `/users/${actors.admin.id}/reset-password`);
    assert.equal(self.status, 409);

    const superUser = await api('post', `/users/${actors.superadmin.id}/reset-password`);
    assert.equal(superUser.status, 403);
  });
});

/* ------------------------------------------------------------------ */

describe('Tarea 7.1 — siempre queda un superadministrador activo', () => {
  it('no permite desactivar ni degradar al último superadministrador de la empresa', async () => {
    // Empresa aislada con un único superadministrador.
    const company = await Company.create({ name: 'Solo uno', slug: `solo-${randomUUID().slice(0, 8)}` });
    const superRole = await Role.create({ companyId: company.id, slug: 'superadmin', name: 'Superadministrador', isSystem: true });
    const adminRole = await Role.create({ companyId: company.id, slug: 'admin', name: 'Administrador', isSystem: true });
    const owner = await User.create({ companyId: company.id, fullName: 'Dueño', username: unique('dueno'), passwordHash: 'x'.repeat(60) });
    await UserRole.create({ userId: owner.id, roleId: superRole.id });

    // Actor superadministrador distinto del dueño (p. ej. un proceso interno).
    const actor = { companyId: company.id, userId: randomUUID(), isSuperadmin: true };

    await assert.rejects(
      userService.update(company.id, owner.id, { status: 'inactive' }, actor),
      /al menos un superadministrador/
    );
    await assert.rejects(
      userService.update(company.id, owner.id, { roleIds: [adminRole.id] }, actor),
      /al menos un superadministrador/
    );

    await UserRole.destroy({ where: { userId: owner.id } });
    await owner.destroy({ force: true });
    await Role.destroy({ where: { companyId: company.id } });
    await AuditLog.destroy({ where: { companyId: company.id } });
    await company.destroy();
  });
});
