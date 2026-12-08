'use strict';

process.env.NODE_ENV = 'test';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const { body } = require('express-validator');

const validate = require('../src/middlewares/validate');
const errorHandler = require('../src/middlewares/errorHandler');
const { paginationRules, searchRule, sortRules } = require('../src/validators/common.validator');
const { getPagination, buildPaginationMeta } = require('../src/utils/pagination');
const { sendSuccess, sendPaginated } = require('../src/utils/response');

/** App mínima de prueba: no se agregan rutas falsas a la API real. */
function buildTestApp() {
  const app = express();
  app.use(express.json());

  app.get(
    '/items',
    validate([...paginationRules, searchRule, ...sortRules(['name', 'created_at'])]),
    (req, res) => {
      const { page, limit, offset } = getPagination(req.validated);
      const meta = buildPaginationMeta({ total: 45, page, limit });
      sendPaginated(res, [], { ...meta, offset, validated: req.validated });
    }
  );

  app.post(
    '/items',
    validate([
      body('name').isString().trim().notEmpty().withMessage('El nombre es obligatorio'),
      body('email').isEmail().withMessage('El correo no es válido').normalizeEmail(),
    ]),
    (req, res) => sendSuccess(res, req.validated, { statusCode: 201 })
  );

  app.use(errorHandler);
  return app;
}

const app = buildTestApp();

describe('Tarea 1.3 — middleware validate', () => {
  it('datos válidos llegan saneados en req.validated', async () => {
    const res = await request(app)
      .post('/items')
      .send({ name: '  Acme SAS  ', email: 'Ventas@Acme.com' });

    assert.equal(res.status, 201);
    assert.equal(res.body.data.name, 'Acme SAS');
    assert.equal(res.body.data.email, 'ventas@acme.com');
  });

  it('descarta campos no declarados (protección contra asignación masiva)', async () => {
    const res = await request(app)
      .post('/items')
      .send({ name: 'Acme', email: 'a@acme.com', company_id: 999, role: 'superadmin' });

    assert.equal(res.status, 201);
    assert.equal(res.body.data.company_id, undefined);
    assert.equal(res.body.data.role, undefined);
  });

  it('datos inválidos responden 422 con el detalle por campo', async () => {
    const res = await request(app).post('/items').send({ name: '   ', email: 'no-es-correo' });

    assert.equal(res.status, 422);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
    assert.deepEqual(
      res.body.error.details.map((d) => d.field).sort(),
      ['email', 'name']
    );
    const nameError = res.body.error.details.find((d) => d.field === 'name');
    assert.equal(nameError.message, 'El nombre es obligatorio');
    assert.equal(nameError.location, 'body');
  });
});

describe('Tarea 1.3 — paginación, búsqueda y orden', () => {
  it('sin parámetros usa page=1 y limit=20', async () => {
    const res = await request(app).get('/items');

    assert.equal(res.status, 200);
    assert.equal(res.body.meta.page, 1);
    assert.equal(res.body.meta.limit, 20);
    assert.equal(res.body.meta.offset, 0);
    assert.equal(res.body.meta.totalPages, 3);
  });

  it('convierte page y limit a enteros y calcula el offset', async () => {
    const res = await request(app).get('/items?page=3&limit=10');

    assert.equal(res.body.meta.validated.page, 3);
    assert.equal(res.body.meta.offset, 20);
    assert.equal(res.body.meta.totalPages, 5);
    assert.equal(res.body.meta.hasNextPage, true);
    assert.equal(res.body.meta.hasPrevPage, true);
  });

  it('rechaza limit mayor a 100 y page no numérico', async () => {
    const res = await request(app).get('/items?page=abc&limit=500');

    assert.equal(res.status, 422);
    assert.deepEqual(res.body.error.details.map((d) => d.field).sort(), ['limit', 'page']);
  });

  it('sort solo acepta campos de la lista blanca', async () => {
    const bad = await request(app).get('/items?sort=password_hash');
    assert.equal(bad.status, 422);

    const good = await request(app).get('/items?sort=name&order=DESC&search=%20acme%20');
    assert.equal(good.status, 200);
    assert.equal(good.body.meta.validated.order, 'desc');
    assert.equal(good.body.meta.validated.search, 'acme');
  });
});

describe('Tarea 1.3 — utilidades de paginación', () => {
  it('getPagination nunca supera el máximo ni baja de 1', () => {
    assert.deepEqual(getPagination({ page: 0, limit: 1000 }), { page: 1, limit: 100, offset: 0 });
  });

  it('buildPaginationMeta con 0 resultados', () => {
    assert.deepEqual(buildPaginationMeta({ total: 0, page: 1, limit: 20 }), {
      page: 1,
      limit: 20,
      total: 0,
      totalPages: 0,
      hasNextPage: false,
      hasPrevPage: false,
    });
  });
});
