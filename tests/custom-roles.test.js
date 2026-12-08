'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const { sequelize, Company, Role, UserRole, AuditLog } = require('../src/api/models');
const { slugify } = require('../src/services/roles.service');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const trackedUsers = [];
const createdRoleIds = [];
const tokens = {};
let nexoon;

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  for (const role of ['superadmin', 'admin', 'developer']) {
    const entry = await newUser(role);
    tokens[role] = entry.token;
    tokens[`${role}User`] = entry.user;
  }
});

after(async () => {
  await removeTestUsers(trackedUsers);
  if (createdRoleIds.length) {
    await UserRole.destroy({ where: { roleId: createdRoleIds } });
    await Role.destroy({ where: { id: createdRoleIds } });
  }
  await AuditLog.destroy({ where: { companyId: nexoon.id } });
  await sequelize.close();
});

async function newUser(roleSlug) {
  const entry = await createTestUser({ role: roleSlug });
  trackedUsers.push(entry);
  const res = await request(app)
    .post('/api/v1/auth/login')
    .send({ identifier: entry.user.username, password: entry.password });
  return { ...entry, token: res.body.data.accessToken, profile: res.body.data.user };
}

const api = (method, path, token) =>
  request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${token}`);

async function createRole(body, token = tokens.superadmin) {
  const res = await api('post', '/roles', token).send(body);
  if (res.status === 201) createdRoleIds.push(res.body.data.id);
  return res;
}

const unique = (label) => `${label} ${randomUUID().slice(0, 5)}`;

/* ------------------------------------------------------------------ */

describe('Tarea 7.2 — slug de roles', () => {
  it('se genera del nombre sin tildes ni símbolos', () => {
    assert.equal(slugify('Contador Externo'), 'contador_externo');
    assert.equal(slugify('  Ñandú & Ñoño!! '), 'nandu_nono');
    assert.equal(slugify('!!!'), 'rol');
  });
});

describe('Tarea 7.2 — crear roles personalizados', () => {
  it('crea el rol con sus permisos, slug automático y auditoría', async () => {
    const name = unique('Contador Externo');
    const res = await createRole({
      name,
      description: 'Solo consulta finanzas y reportes',
      permissions: ['finance.read', 'reports.read', 'reports.financial'],
    });

    assert.equal(res.status, 201);
    assert.equal(res.body.data.isSystem, false);
    assert.equal(res.body.data.usersCount, 0);
    assert.match(res.body.data.slug, /^contador_externo_[a-z0-9]+$/);
    assert.deepEqual(res.body.data.permissions, ['finance.read', 'reports.financial', 'reports.read']);

    const log = await AuditLog.findOne({ where: { action: 'role.created', entityId: res.body.data.id } });
    assert.deepEqual(log.newValues.permissions, ['finance.read', 'reports.financial', 'reports.read']);
  });

  it('no repite nombres (sin mayúsculas ni tildes) y genera slugs distintos', async () => {
    const name = unique('Auditoría Interna');
    await createRole({ name, permissions: ['audit.read'] });
    const duplicate = await createRole({ name: name.toUpperCase().replace('Í', 'I'), permissions: ['audit.read'] });
    assert.equal(duplicate.status, 409);

    // Un nombre que produce el mismo slug que un rol base recibe sufijo.
    const clash = await createRole({ name: 'Admin', permissions: ['dashboard.read'] });
    assert.equal(clash.status, 201);
    assert.equal(clash.body.data.slug, 'admin_2');
  });

  it('valida los permisos: deben existir, tener formato y haber al menos uno', async () => {
    assert.equal((await createRole({ name: unique('Vacío'), permissions: [] })).status, 422);
    assert.equal((await createRole({ name: unique('Malo'), permissions: ['NoValido'] })).status, 422);

    const missing = await createRole({ name: unique('Inexistente'), permissions: ['finance.read', 'magic.fly'] });
    assert.equal(missing.status, 422);
    assert.match(missing.body.error.details[0].message, /magic\.fly/);
  });

  it('sin roles.manage responde 403 (el administrador no gestiona roles)', async () => {
    const res = await createRole({ name: unique('Intento'), permissions: ['dashboard.read'] }, tokens.admin);
    assert.equal(res.status, 403);
  });
});

/* ------------------------------------------------------------------ */

describe('Tarea 7.2 — efecto inmediato en los usuarios', () => {
  it('un usuario con el rol recibe exactamente sus permisos, y los cambios aplican al instante', async () => {
    const created = await createRole({ name: unique('Lector Empresa'), permissions: ['dashboard.read'] });
    const role = created.body.data;
    const member = await newUser(role.slug);

    assert.deepEqual(member.profile.permissions, ['dashboard.read']);
    assert.equal((await api('get', '/company', member.token)).status, 403);

    // Se le agrega company.read: el mismo token ya puede ver la empresa.
    await api('patch', `/roles/${role.id}`, tokens.superadmin).send({ permissions: ['dashboard.read', 'company.read'] });
    assert.equal((await api('get', '/company', member.token)).status, 200);

    // Se le quita: deja de poder de inmediato.
    await api('patch', `/roles/${role.id}`, tokens.superadmin).send({ permissions: ['dashboard.read'] });
    assert.equal((await api('get', '/company', member.token)).status, 403);

    const log = await AuditLog.findOne({ where: { action: 'role.updated', entityId: role.id }, order: [['createdAt', 'DESC']] });
    assert.deepEqual(log.oldValues.permissions, ['company.read', 'dashboard.read']);
    assert.deepEqual(log.newValues.permissions, ['dashboard.read']);
  });
});

/* ------------------------------------------------------------------ */

describe('Tarea 7.2 — roles base y eliminación', () => {
  it('los roles base no se modifican ni se eliminan', async () => {
    const admin = await Role.findOne({ where: { companyId: nexoon.id, slug: 'admin' } });
    const edit = await api('patch', `/roles/${admin.id}`, tokens.superadmin).send({ name: 'Otro nombre' });
    const remove = await api('delete', `/roles/${admin.id}`, tokens.superadmin);
    assert.equal(edit.status, 409);
    assert.equal(remove.status, 409);
    assert.match(edit.body.error.message, /rol base/);
  });

  it('no elimina un rol con usuarios asignados; sin usuarios sí, con auditoría', async () => {
    const created = await createRole({ name: unique('Temporal'), permissions: ['dashboard.read'] });
    const role = created.body.data;
    const member = await newUser(role.slug);

    const blocked = await api('delete', `/roles/${role.id}`, tokens.superadmin);
    assert.equal(blocked.status, 409);
    assert.match(blocked.body.error.message, /1 usuario/);

    await UserRole.destroy({ where: { userId: member.user.id, roleId: role.id } });
    const ok = await api('delete', `/roles/${role.id}`, tokens.superadmin);
    assert.equal(ok.status, 204);
    assert.equal((await api('get', `/roles/${role.id}`, tokens.superadmin)).status, 404);

    const log = await AuditLog.findOne({ where: { action: 'role.deleted', entityId: role.id } });
    assert.deepEqual(log.oldValues.permissions, ['dashboard.read']);
  });

  it('no toca roles de otra empresa (404)', async () => {
    const other = await Company.create({ name: 'Otra', slug: `otra-${randomUUID().slice(0, 8)}` });
    const foreign = await Role.create({ companyId: other.id, slug: 'ajeno', name: 'Ajeno' });

    assert.equal((await api('patch', `/roles/${foreign.id}`, tokens.superadmin).send({ name: 'Mío' })).status, 404);
    assert.equal((await api('delete', `/roles/${foreign.id}`, tokens.superadmin)).status, 404);

    await foreign.destroy();
    await other.destroy();
  });
});

/* ------------------------------------------------------------------ */

describe('Tarea 7.2 — sin escalamiento de privilegios', () => {
  it('quien gestiona roles sin ser superadministrador no otorga ni quita permisos que no tiene', async () => {
    const managerRole = await createRole({
      name: unique('Gestor de roles'),
      permissions: ['roles.read', 'roles.manage', 'finance.read', 'reports.read'],
    });
    const manager = await newUser(managerRole.body.data.slug);

    const escalate = await createRole({ name: unique('Escalada'), permissions: ['finance.read', 'company.update'] }, manager.token);
    assert.equal(escalate.status, 403);
    assert.match(escalate.body.error.message, /company\.update/);

    const allowed = await createRole({ name: unique('Permitido'), permissions: ['finance.read'] }, manager.token);
    assert.equal(allowed.status, 201);

    // Un rol creado por el superadministrador con un permiso que el gestor no tiene:
    const foreignPerm = await createRole({ name: unique('Con auditoría'), permissions: ['audit.read', 'reports.read'] });
    const strip = await api('patch', `/roles/${foreignPerm.body.data.id}`, manager.token).send({ permissions: ['reports.read'] });
    assert.equal(strip.status, 403);
    assert.match(strip.body.error.message, /quitar/);
  });

  it('el administrador no puede asignar un rol con permisos que él no tiene', async () => {
    const powerful = await createRole({ name: unique('Dueño de empresa'), permissions: ['company.read', 'company.update'] });
    const mild = await createRole({ name: unique('Solo tablero'), permissions: ['dashboard.read'] });
    const target = tokens.developerUser;

    const escalate = await api('patch', `/users/${target.id}`, tokens.admin).send({ roleIds: [powerful.body.data.id] });
    assert.equal(escalate.status, 403);
    assert.match(escalate.body.error.message, /company\.update/);

    const ok = await api('patch', `/users/${target.id}`, tokens.admin).send({ roleIds: [mild.body.data.id] });
    assert.equal(ok.status, 200);

    // Dejarlo como estaba para no afectar otras pruebas.
    const developerRole = await Role.findOne({ where: { companyId: nexoon.id, slug: 'developer' } });
    await UserRole.destroy({ where: { userId: target.id } });
    await UserRole.create({ userId: target.id, roleId: developerRole.id });
  });
});
