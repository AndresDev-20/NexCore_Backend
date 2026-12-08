'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

/** Endurecimiento general de la API (Fase 30, tarea 30.1). */
const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');

const app = require('../src/app');
const { sequelize } = require('../src/api/models');
const { padFailure } = require('../src/services/auth.service');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const tracked = [];
after(async () => {
  await removeTestUsers(tracked);
  await sequelize.close();
});

describe('Respuestas de la API', () => {
  it('no se guardan en caché (no-store), con o sin sesión y también los errores', async () => {
    const entry = await createTestUser({ role: 'developer' });
    tracked.push(entry);
    const token = (await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password })).body.data.accessToken;
    for (const res of [
      await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`),
      await request(app).get('/api/v1/clients'),
      await request(app).get('/api/v1/no-existe'),
      await request(app).get('/api/v1/health'),
    ]) {
      assert.equal(res.headers['cache-control'], 'no-store', res.req.path);
    }
  });

  it('encabezados de seguridad y sin X-Powered-By', async () => {
    const res = await request(app).get('/api/v1/health');
    assert.equal(res.headers['x-powered-by'], undefined);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.match(res.headers['content-security-policy'], /default-src 'self'/);
    assert.match(res.headers['strict-transport-security'], /max-age=/);
  });

  it('JSON roto → 400, cuerpo excesivo → 413, ruta inexistente → 404; sin detalles internos', async () => {
    const broken = await request(app).post('/api/v1/auth/login').set('Content-Type', 'application/json').send('{mal');
    assert.equal(broken.status, 400);
    const big = await request(app).post('/api/v1/auth/login').set('Content-Type', 'application/json').send(`{"identifier":"${'x'.repeat(1_100_000)}"}`);
    assert.equal(big.status, 413);
    const missing = await request(app).get('/api/v1/no-existe');
    assert.equal(missing.status, 404);
    for (const res of [broken, big, missing]) assert.ok(!JSON.stringify(res.body).includes('node_modules') && !JSON.stringify(res.body).includes(' at '));
  });
});

describe('Inicio de sesión', () => {
  it('un fallo espera hasta el mínimo configurado (igual exista o no el usuario)', async () => {
    let start = Date.now();
    await padFailure(start, 150);
    assert.ok(Date.now() - start >= 145, 'espera lo que falta');
    start = Date.now() - 400;
    const before = Date.now();
    await padFailure(start, 150);
    assert.ok(Date.now() - before < 20, 'si ya pasó el mínimo, no espera más');
  });

  it('usuario inexistente y contraseña incorrecta responden igual (mismo código y mensaje)', async () => {
    const entry = await createTestUser({ role: 'developer' });
    tracked.push(entry);
    const unknown = await request(app).post('/api/v1/auth/login').send({ identifier: 'no.existe.nadie', password: 'Clave-incorrecta-1' });
    const wrong = await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: 'Clave-incorrecta-1' });
    assert.equal(unknown.status, 401);
    assert.deepEqual(unknown.body, wrong.body);
  });
});
