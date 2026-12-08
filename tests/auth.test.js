'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');

const app = require('../src/app');
const config = require('../src/config/env');
const { sequelize, User, RefreshToken } = require('../src/api/models');
const authenticate = require('../src/middlewares/authenticate');
const errorHandler = require('../src/middlewares/errorHandler');
const { ALL_KEYS } = require('../src/constants/permissions');
const { createTestUser, removeTestUsers, getRefreshCookie } = require('./helpers/users');

const created = [];
async function newUser(options) {
  const entry = await createTestUser(options);
  created.push(entry);
  return entry;
}

after(async () => {
  await removeTestUsers(created);
  await sequelize.close();
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function login(identifier, password) {
  return request(app).post('/api/v1/auth/login').send({ identifier, password });
}

function refreshWith(cookieValue) {
  const req = request(app).post('/api/v1/auth/refresh');
  if (cookieValue) req.set('Cookie', `nexcore_rt=${encodeURIComponent(cookieValue)}`);
  return req;
}

function me(token) {
  const req = request(app).get('/api/v1/auth/me');
  if (token) req.set('Authorization', `Bearer ${token}`);
  return req;
}

/* ------------------------------------------------------------------ */

describe('Tarea 3.2 — login', () => {
  it('inicia sesión con usuario: access token en JSON y refresh token solo en cookie segura', async () => {
    const { user, password } = await newUser({ role: 'finance' });
    const res = await login(user.username, password);

    assert.equal(res.status, 200);
    assert.ok(res.body.data.accessToken);
    assert.ok(res.body.data.accessTokenExpiresAt);
    assert.equal(res.body.data.refreshToken, undefined, 'el refresh token no debe ir en el JSON');

    const { raw } = getRefreshCookie(res);
    assert.ok(raw, 'debe enviar la cookie nexcore_rt');
    assert.match(raw, /HttpOnly/i);
    assert.match(raw, /SameSite=Strict/i);
    assert.match(raw, /Path=\/api\/v1\/auth/);
    assert.equal(res.headers['cache-control'], 'no-store');

    const profile = res.body.data.user;
    assert.equal(profile.username, user.username);
    assert.equal(profile.company.slug, 'nexoon');
    assert.deepEqual(profile.roles.map((r) => r.slug), ['finance']);
    assert.ok(profile.permissions.includes('finance.approve'));
    assert.equal(profile.passwordHash, undefined);
  });

  it('acepta el correo en lugar del usuario, sin importar mayúsculas', async () => {
    const { user, password } = await newUser();
    const res = await login(user.email.toUpperCase(), password);
    assert.equal(res.status, 200);
  });

  it('usuario inexistente y contraseña incorrecta dan el mismo error', async () => {
    const { user } = await newUser();
    const wrongPassword = await login(user.username, 'Incorrecta123');
    const unknownUser = await login('no.existe', 'Incorrecta123');

    for (const res of [wrongPassword, unknownUser]) {
      assert.equal(res.status, 401);
      assert.equal(res.body.error.code, 'INVALID_CREDENTIALS');
      assert.equal(res.body.error.message, 'Usuario o contraseña incorrectos');
    }
  });

  it('bloquea la cuenta tras 5 intentos fallidos, incluso con la contraseña correcta', async () => {
    const { user, password } = await newUser();
    for (let i = 0; i < config.auth.maxFailedAttempts; i += 1) {
      const res = await login(user.username, 'Incorrecta123');
      assert.equal(res.status, 401);
    }

    const blocked = await login(user.username, password);
    assert.equal(blocked.status, 423);
    assert.equal(blocked.body.error.code, 'ACCOUNT_LOCKED');

    await user.reload();
    assert.ok(user.lockedUntil > new Date());
  });

  it('un login exitoso reinicia el contador de intentos fallidos', async () => {
    const { user, password } = await newUser();
    await login(user.username, 'Incorrecta123');
    await login(user.username, 'Incorrecta123');
    assert.equal((await login(user.username, password)).status, 200);

    await user.reload();
    assert.equal(user.failedLoginAttempts, 0);
    assert.ok(user.lastLoginAt instanceof Date);
  });

  it('un usuario desactivado solo se entera si la contraseña es correcta', async () => {
    const { user, password } = await newUser({ status: 'inactive' });

    const wrong = await login(user.username, 'Incorrecta123');
    assert.equal(wrong.body.error.code, 'INVALID_CREDENTIALS');

    const right = await login(user.username, password);
    assert.equal(right.status, 403);
    assert.equal(right.body.error.code, 'ACCOUNT_DISABLED');
    assert.equal(getRefreshCookie(right).raw, undefined);
  });

  it('valida los datos de entrada', async () => {
    const res = await request(app).post('/api/v1/auth/login').send({ identifier: '  ' });
    assert.equal(res.status, 422);
    assert.deepEqual(res.body.error.details.map((d) => d.field).sort(), ['identifier', 'password']);
  });
});

/* ------------------------------------------------------------------ */

describe('Tarea 3.2 — access token y GET /auth/me', () => {
  it('sin token responde 401 UNAUTHORIZED', async () => {
    const res = await me();
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'UNAUTHORIZED');
  });

  it('un token alterado o firmado con otra clave es rechazado', async () => {
    const { user } = await newUser();
    const forged = jwt.sign({ cid: user.companyId, typ: 'access' }, 'otra-clave-secreta-de-32-caracteres!!', {
      subject: user.id,
      issuer: config.auth.jwtIssuer,
      audience: config.auth.jwtAudience,
      expiresIn: '15m',
    });
    const res = await me(forged);
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'TOKEN_INVALID');
  });

  it('un token vencido responde TOKEN_EXPIRED (el frontend debe refrescar)', async () => {
    const { user } = await newUser();
    const expired = jwt.sign(
      { cid: user.companyId, typ: 'access', exp: Math.floor(Date.now() / 1000) - 60 },
      config.auth.jwtSecret,
      { subject: user.id, issuer: config.auth.jwtIssuer, audience: config.auth.jwtAudience }
    );
    const res = await me(expired);
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'TOKEN_EXPIRED');
  });

  it('el access token dura 15 minutos', async () => {
    const { user, password } = await newUser();
    const res = await login(user.username, password);
    const { iat, exp } = jwt.decode(res.body.data.accessToken);
    assert.equal(exp - iat, 15 * 60);
  });

  it('devuelve el perfil con roles y permisos efectivos', async () => {
    const { user, password } = await newUser({ role: 'developer' });
    const { body } = await login(user.username, password);
    const res = await me(body.data.accessToken);

    assert.equal(res.status, 200);
    assert.equal(res.body.data.id, user.id);
    assert.ok(res.body.data.permissions.includes('tasks.update'));
    assert.ok(!res.body.data.permissions.some((p) => p.startsWith('finance.')));
  });

  it('el superadministrador recibe todos los permisos', async () => {
    const { user, password } = await newUser({ role: 'superadmin' });
    const { body } = await login(user.username, password);
    assert.deepEqual(body.data.user.permissions, [...ALL_KEYS].sort());
  });

  it('si el usuario se desactiva, su token deja de servir de inmediato', async () => {
    const { user, password } = await newUser();
    const { body } = await login(user.username, password);
    await User.update({ status: 'inactive' }, { where: { id: user.id } });

    const res = await me(body.data.accessToken);
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'ACCOUNT_DISABLED');
  });
});

/* ------------------------------------------------------------------ */

describe('Tarea 3.2 — refresh token con rotación', () => {
  it('sin cookie responde 401 REFRESH_TOKEN_MISSING', async () => {
    const res = await refreshWith();
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'REFRESH_TOKEN_MISSING');
  });

  it('entrega un access token nuevo y rota la cookie', async () => {
    const { user, password } = await newUser();
    const loginRes = await login(user.username, password);
    const first = getRefreshCookie(loginRes).value;

    const res = await refreshWith(first);
    assert.equal(res.status, 200);
    assert.ok(res.body.data.accessToken);
    assert.equal(res.body.data.user.id, user.id);

    const second = getRefreshCookie(res).value;
    assert.ok(second);
    assert.notEqual(second, first);
  });

  it('en la base solo se guarda el hash del refresh token', async () => {
    const { user, password } = await newUser();
    const value = getRefreshCookie(await login(user.username, password)).value;
    const stored = await RefreshToken.findOne({ where: { userId: user.id } });

    assert.match(stored.tokenHash, /^[0-9a-f]{64}$/);
    assert.notEqual(stored.tokenHash, value);
  });

  it('reusar un token recién rotado (carrera entre pestañas) no cierra la sesión', async () => {
    const { user, password } = await newUser();
    const first = getRefreshCookie(await login(user.username, password)).value;
    const second = getRefreshCookie(await refreshWith(first)).value;

    const reuse = await refreshWith(first);
    assert.equal(reuse.status, 401);
    assert.equal(reuse.body.error.code, 'REFRESH_TOKEN_ROTATED');

    // El token vigente sigue funcionando.
    assert.equal((await refreshWith(second)).status, 200);
  });

  it('reusar un token viejo (posible robo) revoca toda la sesión', async () => {
    const { user, password } = await newUser();
    const first = getRefreshCookie(await login(user.username, password)).value;
    const second = getRefreshCookie(await refreshWith(first)).value;

    // Simula que el primer token se rotó hace un minuto (fuera del margen de gracia).
    await RefreshToken.update(
      { revokedAt: new Date(Date.now() - 60_000) },
      { where: { userId: user.id, revokedReason: 'rotated' } }
    );

    const attack = await refreshWith(first);
    assert.equal(attack.status, 401);
    assert.equal(attack.body.error.code, 'REFRESH_TOKEN_INVALID');

    // El token legítimo más reciente también quedó revocado.
    const legit = await refreshWith(second);
    assert.equal(legit.status, 401);
    const active = await RefreshToken.count({ where: { userId: user.id, revokedAt: null } });
    assert.equal(active, 0);
  });

  it('un refresh token vencido no sirve', async () => {
    const { user, password } = await newUser();
    const value = getRefreshCookie(await login(user.username, password)).value;
    await RefreshToken.update({ expiresAt: new Date(Date.now() - 1000) }, { where: { userId: user.id } });

    const res = await refreshWith(value);
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'REFRESH_TOKEN_INVALID');
  });
});

/* ------------------------------------------------------------------ */

describe('Tarea 3.2 — logout', () => {
  it('revoca la sesión y borra la cookie', async () => {
    const { user, password } = await newUser();
    const value = getRefreshCookie(await login(user.username, password)).value;

    const res = await request(app)
      .post('/api/v1/auth/logout')
      .set('Cookie', `nexcore_rt=${encodeURIComponent(value)}`);
    assert.equal(res.status, 204);
    assert.match(getRefreshCookie(res).raw ?? '', /Expires=Thu, 01 Jan 1970/);

    assert.equal((await refreshWith(value)).status, 401);
  });

  it('sin sesión también responde 204 (idempotente)', async () => {
    const res = await request(app).post('/api/v1/auth/logout');
    assert.equal(res.status, 204);
  });
});

/* ------------------------------------------------------------------ */

describe('Tarea 3.2 — cambio de contraseña obligatorio', () => {
  // Ruta protegida de prueba que usa authenticate() sin excepciones.
  const protectedApp = express();
  protectedApp.get('/private', authenticate(), (req, res) => res.json({ ok: true }));
  protectedApp.use(errorHandler);

  it('con cambio pendiente: /me funciona pero el resto de rutas protegidas no', async () => {
    const { user, password } = await newUser({ mustChangePassword: true });
    const { body } = await login(user.username, password);
    assert.equal(body.data.user.mustChangePassword, true);

    const meRes = await me(body.data.accessToken);
    assert.equal(meRes.status, 200);

    const blocked = await request(protectedApp)
      .get('/private')
      .set('Authorization', `Bearer ${body.data.accessToken}`);
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error.code, 'PASSWORD_CHANGE_REQUIRED');
  });

  it('rechaza contraseña actual incorrecta, nueva débil o igual a la actual', async () => {
    const { user, password } = await newUser({ mustChangePassword: true });
    const token = (await login(user.username, password)).body.data.accessToken;
    const change = (data) =>
      request(app)
        .post('/api/v1/auth/change-password')
        .set('Authorization', `Bearer ${token}`)
        .send(data);

    const wrongCurrent = await change({ currentPassword: 'Incorrecta123', newPassword: 'NuevaClave2026' });
    assert.equal(wrongCurrent.status, 422);
    assert.equal(wrongCurrent.body.error.details[0].field, 'currentPassword');

    const weak = await change({ currentPassword: password, newPassword: 'solotexto' });
    assert.equal(weak.status, 422);
    assert.match(weak.body.error.details[0].message, /número/);

    const same = await change({ currentPassword: password, newPassword: password });
    assert.equal(same.status, 422);
    assert.match(same.body.error.details[0].message, /diferente/);
  });

  it('al cambiarla: libera el acceso y cierra todas las sesiones anteriores', async () => {
    const { user, password } = await newUser({ mustChangePassword: true });
    const loginRes = await login(user.username, password);
    const oldToken = loginRes.body.data.accessToken;
    const oldRefresh = getRefreshCookie(loginRes).value;

    // El JWT tiene resolución de segundos: se espera para que el token viejo sea anterior al cambio.
    await sleep(1100);

    const res = await request(app)
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${oldToken}`)
      .send({ currentPassword: password, newPassword: 'NuevaClave2026' });

    assert.equal(res.status, 200);
    assert.equal(res.body.data.user.mustChangePassword, false);
    const newToken = res.body.data.accessToken;

    const oldAccess = await me(oldToken);
    assert.equal(oldAccess.status, 401);
    assert.equal(oldAccess.body.error.code, 'TOKEN_REVOKED');
    assert.equal((await refreshWith(oldRefresh)).status, 401);

    const allowed = await request(protectedApp).get('/private').set('Authorization', `Bearer ${newToken}`);
    assert.equal(allowed.status, 200);

    assert.equal((await login(user.username, 'NuevaClave2026')).status, 200);
    assert.equal((await login(user.username, password)).status, 401);
  });
});
