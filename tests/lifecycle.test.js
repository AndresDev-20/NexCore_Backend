'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

/**
 * Registros, salud y ciclo de vida (Fase 30, tarea 30.2): registros sin
 * secretos, identificador por petición, /health/live y /health/ready, revisión
 * de la configuración al arrancar y apagado ordenado con una petición en curso.
 */
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const request = require('supertest');

const app = require('../src/app');
const { redact } = require('../src/utils/logger');
const health = require('../src/services/health.service');
const { start, checkRuntime } = require('../src/lifecycle');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('Registros', () => {
  it('ocultan contraseñas, tokens, cookies y secretos, también anidados', () => {
    const out = redact({ user: 'andres', password: 'x', headers: { authorization: 'Bearer y', cookie: 'z' }, refreshToken: 'r', nested: [{ apiKey: 'k', ok: 1 }] });
    assert.deepEqual(out, { user: 'andres', password: '[oculto]', headers: { authorization: '[oculto]', cookie: '[oculto]' }, refreshToken: '[oculto]', nested: [{ apiKey: '[oculto]', ok: 1 }] });
  });

  it('cada respuesta lleva X-Request-Id: el que llega si es seguro, si no uno nuevo', async () => {
    const fresh = await request(app).get('/api/v1/health/live');
    assert.match(fresh.headers['x-request-id'], UUID);
    const kept = await request(app).get('/api/v1/health/live').set('X-Request-Id', 'nginx-abc12345');
    assert.equal(kept.headers['x-request-id'], 'nginx-abc12345');
    const unsafe = await request(app).get('/api/v1/health/live').set('X-Request-Id', '<script>alert(1)</script>');
    assert.match(unsafe.headers['x-request-id'], UUID);
  });

  it('un error inesperado responde con el código de referencia de la petición', async (t) => {
    t.mock.method(health, 'getLiveness', () => {
      throw new Error('falla interna de prueba');
    });
    const res = await request(app).get('/api/v1/health/live');
    assert.equal(res.status, 500);
    assert.equal(res.body.error.code, 'INTERNAL_ERROR');
    assert.equal(res.body.error.requestId, res.headers['x-request-id']);
  });
});

describe('Salud', () => {
  it('/health/live responde sin tocar la base de datos', async () => {
    const res = await request(app).get('/api/v1/health/live');
    assert.equal(res.status, 200);
    assert.equal(res.body.data.status, 'ok');
    assert.equal(typeof res.body.data.uptimeSeconds, 'number');
  });

  it('/health/ready: listo con la base arriba y las migraciones al día; 503 si falta alguna', async (t) => {
    const ready = await request(app).get('/api/v1/health/ready');
    assert.equal(ready.status, 200, JSON.stringify(ready.body));
    assert.equal(ready.body.data.status, 'ready');
    assert.equal(ready.body.data.dependencies.migrations.status, 'up');
    assert.deepEqual(ready.body.data.dependencies.migrations.pending, []);

    t.mock.method(health, 'checkMigrations', async () => ({ status: 'pending', applied: 1, pending: ['20991231000000-falta.js'] }));
    const pending = await request(app).get('/api/v1/health/ready');
    assert.equal(pending.status, 503);
    assert.equal(pending.body.data.status, 'not_ready');
  });

  it('la revisión de arranque no encuentra errores con la configuración de pruebas', async () => {
    const { errors } = await checkRuntime();
    assert.deepEqual(errors, []);
  });
});

describe('Apagado ordenado', () => {
  it('termina la petición en curso, deja de aceptar conexiones y cierra MySQL', async (t) => {
    const { server, stop } = await start({ port: 0, host: '127.0.0.1', jobs: false });
    const { port } = server.address();
    // Una petición lenta (la salud tarda 400 ms) que está en curso al apagar.
    const original = health.getReadiness;
    t.mock.method(health, 'getReadiness', async () => {
      await new Promise((r) => setTimeout(r, 400));
      return original();
    });
    const inFlight = new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: '/api/v1/health/ready', agent: false }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode, body }));
      }).on('error', reject);
    });
    await new Promise((r) => setTimeout(r, 100));

    const stopped = stop('SIGTERM');
    const response = await inFlight;
    assert.equal(response.status, 200, 'la petición en curso termina bien');
    await stopped;

    const refused = await new Promise((resolve) => {
      http.get({ host: '127.0.0.1', port, path: '/api/v1/health/live', agent: false }, () => resolve(false)).on('error', () => resolve(true));
    });
    assert.equal(refused, true, 'ya no acepta conexiones');
    assert.equal(stop('SIGTERM'), stopped, 'apagar dos veces no repite el cierre');
  });
});
