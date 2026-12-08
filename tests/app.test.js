'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');

const app = require('../src/app');
const { sequelize } = require('../src/api/models');

after(() => sequelize.close());

describe('Base de la API (tareas 1.1 y 1.2)', () => {
  it('GET /api/v1/health responde 200 con el formato estándar', async () => {
    const res = await request(app).get('/api/v1/health');

    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.data.status, 'ok');
    assert.equal(res.body.data.environment, 'test');
    assert.equal(res.body.data.dependencies.database.status, 'up');
    assert.ok(res.body.data.timestamp);
  });

  it('GET /api/v1/health responde 503 si MySQL no está disponible', async (t) => {
    t.mock.method(sequelize, 'authenticate', async () => {
      throw new Error('connect ECONNREFUSED');
    });

    const res = await request(app).get('/api/v1/health');

    assert.equal(res.status, 503);
    assert.equal(res.body.data.status, 'degraded');
    assert.equal(res.body.data.dependencies.database.status, 'down');
  });

  it('una ruta inexistente responde 404 con error estructurado', async () => {
    const res = await request(app).get('/api/v1/no-existe');

    assert.equal(res.status, 404);
    assert.equal(res.body.success, false);
    assert.equal(res.body.error.code, 'NOT_FOUND');
  });

  it('un JSON mal formado responde 400, no 500', async () => {
    const res = await request(app)
      .post('/api/v1/health')
      .set('Content-Type', 'application/json')
      .send('{"mal": ');

    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'BAD_REQUEST');
  });

  it('un cuerpo mayor al límite responde 413', async () => {
    const res = await request(app)
      .post('/api/v1/health')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ data: 'x'.repeat(1_100_000) }));

    assert.equal(res.status, 413);
    assert.equal(res.body.error.code, 'PAYLOAD_TOO_LARGE');
  });

  it('aplica cabeceras de seguridad de Helmet y oculta X-Powered-By', async () => {
    const res = await request(app).get('/api/v1/health');

    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.ok(res.headers['content-security-policy']);
    assert.equal(res.headers['x-powered-by'], undefined);
  });

  it('CORS permite el origen configurado con credenciales', async () => {
    const res = await request(app)
      .get('/api/v1/health')
      .set('Origin', 'http://localhost:5173');

    assert.equal(res.headers['access-control-allow-origin'], 'http://localhost:5173');
    assert.equal(res.headers['access-control-allow-credentials'], 'true');
  });

  it('CORS no autoriza un origen desconocido', async () => {
    const res = await request(app)
      .get('/api/v1/health')
      .set('Origin', 'https://sitio-malicioso.com');

    assert.equal(res.headers['access-control-allow-origin'], undefined);
  });
});
