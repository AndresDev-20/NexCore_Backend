'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

/**
 * Inventario de seguridad de TODAS las rutas (Fase 30, tarea 30.1).
 *
 * Recorre los routers de Express y exige, para cada ruta:
 * - sesión (authenticate), salvo las públicas declaradas aquí con su motivo;
 * - un permiso (authorize/authorizeAny o withAccess), salvo las del propio
 *   usuario declaradas aquí;
 * - que el permiso se revise ANTES de validar los datos (sin permiso → 403,
 *   nunca un 422 que revele cómo es la petición);
 * - que cada permiso usado exista en la base (un error de escritura dejaría
 *   la ruta cerrada para todos salvo el superadministrador).
 * Y lo comprueba en vivo: sin sesión, 401 en todas; con un rol sin el
 * permiso, 403.
 *
 * Una ruta nueva sin protección hace fallar esta prueba: hay que protegerla o
 * declararla aquí, a conciencia.
 */
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const { sequelize, Permission } = require('../src/api/models');
const { getUserAccess } = require('../src/services/access.service');
const { createTestUser, removeTestUsers } = require('./helpers/users');

/** Rutas sin sesión de usuario, con su motivo. */
const PUBLIC_ROUTES = {
  'GET /api/v1/health/': 'Estado del servicio (para Nginx/PM2); no expone datos de negocio',
  'GET /api/v1/health/live': 'Vivo: el proceso responde (sin datos)',
  'GET /api/v1/health/ready': 'Listo: base de datos y migraciones al día (sin datos de negocio)',
  'POST /api/v1/auth/login': 'Inicio de sesión (límite por IP y bloqueo por intentos)',
  'POST /api/v1/auth/refresh': 'Renueva la sesión con la cookie httpOnly',
  'POST /api/v1/auth/logout': 'Cierra la sesión de la cookie',
  'PUT /api/v1/integrations/manifest': 'Productos: credencial de la instalación (installationAuth)',
  'POST /api/v1/integrations/heartbeat': 'Productos: credencial de la instalación (installationAuth)',
  'GET /api/v1/integrations/licenses': 'Productos: credencial de la instalación (installationAuth)',
  'GET /api/v1/monitoring/agent/nexcore-agent.sh': 'Script del agente; no lleva secretos',
  'POST /api/v1/monitoring/agent/report': 'Agente: credencial del servidor (agentAuth)',
};

/** Rutas con sesión que actúan solo sobre el propio usuario (no necesitan permiso). */
const SELF_SERVICE_ROUTES = {
  'GET /api/v1/auth/me': 'Su perfil y permisos',
  'POST /api/v1/auth/change-password': 'Su contraseña',
  'GET /api/v1/notifications/': 'Su bandeja',
  'GET /api/v1/notifications/unread-count': 'Su bandeja',
  'POST /api/v1/notifications/read-all': 'Su bandeja',
  'POST /api/v1/notifications/:id/read': 'Un aviso suyo (ajeno → 404)',
  'POST /api/v1/notifications/preferences/test-email': 'Correo de prueba a su propia dirección',
};

/** Middlewares que autentican a quien no es un usuario. */
const MACHINE_AUTH = ['installationAuth', 'agentAuth'];

function inventory() {
  const out = [];
  const walk = (stack, prefix, inherited) => {
    const chain = [...inherited];
    for (const layer of stack) {
      if (layer.route) {
        const handlers = layer.route.stack.map((l) => l.handle);
        for (const method of Object.keys(layer.route.methods)) {
          out.push({ key: `${method.toUpperCase()} ${prefix}${layer.route.path}`, method, path: `${prefix}${layer.route.path}`, chain: [...chain, ...handlers] });
        }
      } else if (layer.handle?.stack) {
        walk(layer.handle.stack, prefix + (layer.rawPath === '/' ? '' : (layer.rawPath ?? '')), chain);
      } else {
        chain.push(layer.handle);
      }
    }
  };
  walk(app.router.stack, '', []);
  return out.map((r) => {
    const names = r.chain.map((fn) => fn.name);
    const authz = r.chain.filter((fn) => fn.name === 'authorizeMiddleware');
    return {
      ...r,
      names,
      authenticated: names.includes('authenticateMiddleware'),
      machine: names.some((n) => MACHINE_AUTH.includes(n)),
      authorized: authz.length > 0 || names.includes('withAccess'),
      checks: authz.map((fn) => ({ permissions: fn.permissions, mode: fn.mode })),
    };
  });
}

const routes = inventory();
const trackedUsers = [];

/** Ruta con parámetros de ejemplo (identificadores que no existen). */
const SAMPLE_PARAMS = { key: 'income', entityType: 'client', code: 'COP', currencyCode: 'COP' };
const concrete = (path) => path.replace(/:(\w+)/g, (_, name) => SAMPLE_PARAMS[name] ?? randomUUID());

after(async () => {
  await removeTestUsers(trackedUsers);
  await sequelize.close();
});

describe('Inventario de rutas', () => {
  it('hay rutas que revisar (el recorrido de Express funciona)', () => {
    assert.ok(routes.length > 200, `solo ${routes.length} rutas`);
    assert.ok(routes.some((r) => r.key === 'GET /api/v1/clients/'));
  });

  it('toda ruta exige sesión, salvo las públicas declaradas (y no sobran declaraciones)', () => {
    const unprotected = routes.filter((r) => !r.authenticated).map((r) => r.key);
    assert.deepEqual(unprotected.sort(), Object.keys(PUBLIC_ROUTES).sort());
    for (const route of routes.filter((r) => r.key.includes('/integrations/') || r.key.endsWith('/agent/report'))) {
      assert.ok(route.machine, `${route.key} debe autenticar la credencial de la máquina`);
    }
  });

  it('toda ruta con sesión exige un permiso, salvo las del propio usuario declaradas', () => {
    const withoutPermission = routes.filter((r) => r.authenticated && !r.authorized).map((r) => r.key);
    assert.deepEqual(withoutPermission.sort(), Object.keys(SELF_SERVICE_ROUTES).sort());
  });

  it('el permiso se revisa antes de validar los datos', () => {
    const late = routes.filter((r) => {
      const validation = r.names.indexOf('validationMiddleware');
      const permission = r.names.findIndex((n) => n === 'authorizeMiddleware');
      return validation >= 0 && permission > validation;
    });
    assert.deepEqual(late.map((r) => r.key), []);
  });

  it('cada permiso usado en una ruta existe en la base', async () => {
    const used = new Set(routes.flatMap((r) => r.checks.flatMap((c) => c.permissions)));
    const existing = new Set((await Permission.findAll({ attributes: ['key'] })).map((p) => p.key));
    const missing = [...used].filter((key) => !existing.has(key));
    assert.deepEqual(missing, []);
    assert.ok(used.size > 30);
  });
});

describe('En vivo', () => {
  const roles = {};
  before(async () => {
    for (const role of ['developer', 'sales', 'finance']) {
      const entry = await createTestUser({ role });
      trackedUsers.push(entry);
      const res = await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password });
      const access = await getUserAccess(entry.user.id);
      roles[role] = { token: res.body.data.accessToken, permissions: new Set(access.permissions) };
    }
  });

  it('sin sesión, toda ruta protegida responde 401', async () => {
    const wrong = [];
    for (const route of routes.filter((r) => r.authenticated)) {
      const res = await request(app)[route.method](concrete(route.path)).send({});
      if (res.status !== 401) wrong.push(`${route.key} → ${res.status}`);
    }
    assert.deepEqual(wrong, []);
  });

  it('con un token inválido, 401 (no 500)', async () => {
    const res = await request(app).get('/api/v1/clients').set('Authorization', 'Bearer x.y.z');
    assert.equal(res.status, 401);
  });

  it('un rol sin el permiso recibe 403 en cada ruta que lo exige', async () => {
    const wrong = [];
    let checked = 0;
    for (const [role, { token, permissions }] of Object.entries(roles)) {
      for (const route of routes.filter((r) => r.checks.length)) {
        const allowed = route.checks.every((c) => (c.mode === 'all' ? c.permissions.every((p) => permissions.has(p)) : c.permissions.some((p) => permissions.has(p))));
        if (allowed) continue;
        checked += 1;
        const res = await request(app)[route.method](concrete(route.path)).set('Authorization', `Bearer ${token}`).send({});
        if (res.status !== 403) wrong.push(`${role}: ${route.key} → ${res.status}`);
      }
    }
    assert.deepEqual(wrong, []);
    assert.ok(checked > 100, `solo ${checked} combinaciones`);
  });
});
