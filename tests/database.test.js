'use strict';

process.env.NODE_ENV = 'test';

const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const {
  UniqueConstraintError,
  ValidationError,
  ValidationErrorItem,
  ForeignKeyConstraintError,
  ConnectionRefusedError,
} = require('sequelize');

const { sequelize } = require('../src/api/models');
const dbConfig = require('../src/api/config/config');
const { normalizeError } = require('../src/middlewares/errorHandler');

after(() => sequelize.close());

describe('Tarea 1.2 — MySQL y Sequelize', () => {
  it('las pruebas se conectan a la base de test, nunca a la de desarrollo', async () => {
    await sequelize.authenticate();
    const [[row]] = await sequelize.query('SELECT DATABASE() AS db');

    assert.match(row.db, /_test$/);
    assert.equal(row.db, dbConfig.test.database);
  });

  it('la sesión de MySQL trabaja en UTC', async () => {
    const [[row]] = await sequelize.query('SELECT @@session.time_zone AS tz');
    assert.equal(row.tz, '+00:00');
  });

  it('DECIMAL llega como string exacto (sin errores de coma flotante)', async () => {
    const [[row]] = await sequelize.query(
      'SELECT CAST(0.1 AS DECIMAL(18,2)) + CAST(0.2 AS DECIMAL(18,2)) AS total'
    );
    assert.equal(row.total, '0.30');
  });

  it('la conexión usa utf8mb4 (tildes, ñ y emojis)', async () => {
    const [[row]] = await sequelize.query("SELECT 'Peñalosa ñandú 🚀' AS text");
    assert.equal(row.text, 'Peñalosa ñandú 🚀');
  });
});

describe('Tarea 1.2 — traducción de errores de Sequelize', () => {
  const item = new ValidationErrorItem('email must be unique', 'unique violation', 'email');

  it('UniqueConstraintError → 409 CONFLICT con el campo', () => {
    const err = normalizeError(new UniqueConstraintError({ errors: [item] }));
    assert.equal(err.statusCode, 409);
    assert.equal(err.code, 'CONFLICT');
    assert.deepEqual(err.details, [{ field: 'email', message: 'email must be unique' }]);
  });

  it('ValidationError → 422 VALIDATION_ERROR', () => {
    const err = normalizeError(new ValidationError('inválido', [item]));
    assert.equal(err.statusCode, 422);
    assert.equal(err.code, 'VALIDATION_ERROR');
  });

  it('ForeignKeyConstraintError → 409 sin exponer SQL', () => {
    const err = normalizeError(new ForeignKeyConstraintError({ message: 'FK fails `db`.`table`' }));
    assert.equal(err.statusCode, 409);
    assert.doesNotMatch(err.message, /`/);
  });

  it('error de conexión → 503 DATABASE_UNAVAILABLE', () => {
    const err = normalizeError(new ConnectionRefusedError(new Error('ECONNREFUSED')));
    assert.equal(err.statusCode, 503);
    assert.equal(err.code, 'DATABASE_UNAVAILABLE');
  });

  it('un error desconocido no se traduce (será 500)', () => {
    assert.equal(normalizeError(new Error('boom')), null);
  });
});
