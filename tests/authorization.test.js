'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const express = require('express');
const request = require('supertest');

const app = require('../src/app');
const {
  sequelize,
  Company,
  Role,
  Permission,
  RolePermission,
  UserRole,
  RefreshToken,
} = require('../src/api/models');
const authenticate = require('../src/middlewares/authenticate');
const { authorize, authorizeAny, hasPermission } = require('../src/middlewares/authorize');
const { createRateLimiter } = require('../src/middlewares/rateLimit');
const errorHandler = require('../src/middlewares/errorHandler');
const { tenantWhere } = require('../src/utils/tenant');
const { runSessionCleanup } = require('../src/jobs/session-cleanup.job');
const { PERMISSIONS } = require('../src/constants/permissions');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const createdUsers = [];
const cleanups = [];

after(async () => {
  await removeTestUsers(createdUsers);
  for (const cleanup of cleanups.reverse()) await cleanup();
  await sequelize.close();
});

async function userWithToken(options) {
  const entry = await createTestUser(options);
  createdUsers.push(entry);
  const res = await request(app)
    .post('/api/v1/auth/login')
    .send({ identifier: entry.user.username, password: entry.password });
  assert.equal(res.status, 200);
  return { ...entry, token: res.body.data.accessToken };
}

const get = (path, token) => {
  const req = request(app).get(`/api/v1${path}`);
  if (token) req.set('Authorization', `Bearer ${token}`);
  return req;
};

/** App mínima para probar authorize() con permisos arbitrarios. */
function buildProbeApp() {
  const probe = express();
  probe.get('/all', authenticate(), authorize('tasks.read', 'finance.read'), (req, res) => res.json({ ok: true }));
  probe.get('/any', authenticate(), authorizeAny('tasks.read', 'finance.read'), (req, res) => res.json({ ok: true }));
  probe.get('/unknown', authenticate(), authorize('permiso.inexistente'), (req, res) => res.json({ ok: true }));
  probe.get('/check', authenticate(), async (req, res) => {
    res.json({ financial: await hasPermission(req, 'projects.financial') });
  });
  probe.use(errorHandler);
  return probe;
}

/* ------------------------------------------------------------------ */

describe('Tarea 3.3 — authorize()', () => {
  const probe = buildProbeApp();

  it('sin el permiso requerido responde 403 FORBIDDEN', async () => {
    const { token } = await userWithToken({ role: 'developer' });
    const res = await get('/roles', token);
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'FORBIDDEN');
  });

  it('sin token responde 401 antes de evaluar permisos', async () => {
    const res = await get('/roles');
    assert.equal(res.status, 401);
  });

  it('authorize exige TODOS los permisos; authorizeAny, al menos uno', async () => {
    const { token } = await userWithToken({ role: 'developer' }); // tiene tasks.read, no finance.read
    const auth = (path) => request(probe).get(path).set('Authorization', `Bearer ${token}`);

    assert.equal((await auth('/all')).status, 403);
    assert.equal((await auth('/any')).status, 200);
  });

  it('el superadministrador pasa incluso permisos que no existen todavía', async () => {
    const superadmin = await userWithToken({ role: 'superadmin' });
    const admin = await userWithToken({ role: 'admin' });

    const asSuper = await request(probe).get('/unknown').set('Authorization', `Bearer ${superadmin.token}`);
    const asAdmin = await request(probe).get('/unknown').set('Authorization', `Bearer ${admin.token}`);
    assert.equal(asSuper.status, 200);
    assert.equal(asAdmin.status, 403);
  });

  it('hasPermission permite decidir dentro de un servicio (p. ej. ocultar importes)', async () => {
    const pm = await userWithToken({ role: 'project_manager' });
    const finance = await userWithToken({ role: 'finance' });

    const asPm = await request(probe).get('/check').set('Authorization', `Bearer ${pm.token}`);
    const asFinance = await request(probe).get('/check').set('Authorization', `Bearer ${finance.token}`);
    assert.equal(asPm.body.financial, false);
    assert.equal(asFinance.body.financial, true);
  });

  it('quitar un permiso a un rol tiene efecto inmediato, sin esperar a que venza el token', async () => {
    const company = await Company.findOne({ where: { slug: 'nexoon' } });
    const role = await Role.create({ companyId: company.id, slug: `temporal_${Date.now()}`, name: 'Temporal' });
    const permission = await Permission.findOne({ where: { key: 'roles.read' } });
    await RolePermission.create({ roleId: role.id, permissionId: permission.id });

    const { user, token } = await userWithToken({ role: 'developer' });
    await UserRole.create({ userId: user.id, roleId: role.id });
    cleanups.push(async () => {
      await UserRole.destroy({ where: { roleId: role.id } });
      await role.destroy();
    });

    assert.equal((await get('/roles', token)).status, 200);

    await RolePermission.destroy({ where: { roleId: role.id } });
    assert.equal((await get('/roles', token)).status, 403);
  });
});

/* ------------------------------------------------------------------ */

describe('Tarea 3.3 — GET /roles y /permissions', () => {
  it('lista los roles de la empresa con permisos y cantidad de usuarios', async () => {
    const { token } = await userWithToken({ role: 'admin' });
    const res = await get('/roles', token);

    assert.equal(res.status, 200);
    const superadmin = res.body.data.find((r) => r.slug === 'superadmin');
    assert.ok(superadmin.isSystem);
    assert.ok(superadmin.usersCount >= 1);
    assert.equal(superadmin.permissions.length, PERMISSIONS.length);
  });

  it('GET /roles/:id con un id mal formado responde 422', async () => {
    const { token } = await userWithToken({ role: 'admin' });
    const res = await get('/roles/123', token);
    assert.equal(res.status, 422);
  });

  it('GET /permissions devuelve el catálogo agrupado por módulo', async () => {
    const { token } = await userWithToken({ role: 'admin' });
    const res = await get('/permissions', token);

    assert.equal(res.status, 200);
    const total = res.body.data.reduce((sum, group) => sum + group.permissions.length, 0);
    assert.equal(total, PERMISSIONS.length);
    assert.ok(res.body.data.some((group) => group.module === 'finance'));
  });
});

/* ------------------------------------------------------------------ */

describe('Tarea 3.3 — aislamiento entre empresas', () => {
  it('un usuario no puede ver ni listar roles de otra empresa (404, no 403)', async () => {
    const other = await Company.create({ name: 'Otra Empresa', slug: `otra-${randomUUID().slice(0, 8)}` });
    const foreignRole = await Role.create({ companyId: other.id, slug: 'ajeno', name: 'Rol ajeno' });
    cleanups.push(async () => {
      await foreignRole.destroy();
      await other.destroy();
    });

    const { token } = await userWithToken({ role: 'superadmin' });

    const detail = await get(`/roles/${foreignRole.id}`, token);
    assert.equal(detail.status, 404);
    assert.equal(detail.body.error.code, 'NOT_FOUND');

    const list = await get('/roles', token);
    assert.ok(!list.body.data.some((r) => r.id === foreignRole.id));
  });

  it('tenantWhere ignora un company_id enviado por el cliente', () => {
    const where = tenantWhere('empresa-del-token', { companyId: 'empresa-del-atacante', status: 'active' });
    assert.deepEqual(where, { companyId: 'empresa-del-token', status: 'active' });
  });
});

/* ------------------------------------------------------------------ */

describe('Tarea 3.3 — límite de peticiones', () => {
  it('después del límite responde 429 RATE_LIMITED con Retry-After', async () => {
    const limited = express();
    limited.use(createRateLimiter({ windowMs: 60_000, limit: 3, message: 'Demasiadas', enabledInTest: true }));
    limited.get('/', (req, res) => res.json({ ok: true }));

    for (let i = 0; i < 3; i += 1) {
      assert.equal((await request(limited).get('/')).status, 200);
    }
    const blocked = await request(limited).get('/');
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.error.code, 'RATE_LIMITED');
    assert.ok(blocked.headers['retry-after']);
  });
});

/* ------------------------------------------------------------------ */

describe('Tarea 3.3 — limpieza de sesiones', () => {
  it('borra solo las sesiones vencidas o revocadas hace más de 30 días', async () => {
    const { user } = await createTestUser();
    createdUsers.push({ user });

    const day = 24 * 60 * 60 * 1000;
    const base = { userId: user.id, familyId: randomUUID() };
    const make = (overrides) =>
      RefreshToken.create({
        ...base,
        tokenHash: randomUUID().replace(/-/g, '').padEnd(64, '0'),
        expiresAt: new Date(Date.now() + 7 * day),
        ...overrides,
      });

    const oldExpired = await make({ expiresAt: new Date(Date.now() - 40 * day) });
    const oldRevoked = await make({ revokedAt: new Date(Date.now() - 40 * day), revokedReason: 'logout' });
    const recentExpired = await make({ expiresAt: new Date(Date.now() - 1 * day) });
    const active = await make({});

    const deleted = await runSessionCleanup();
    assert.ok(deleted >= 2);

    assert.equal(await RefreshToken.findByPk(oldExpired.id), null);
    assert.equal(await RefreshToken.findByPk(oldRevoked.id), null);
    assert.ok(await RefreshToken.findByPk(recentExpired.id));
    assert.ok(await RefreshToken.findByPk(active.id));
  });
});
