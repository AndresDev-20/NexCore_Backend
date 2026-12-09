'use strict';

const fs = require('node:fs');
const path = require('node:path');
const config = require('../config/env');
const { sequelize } = require('../api/models');

const MIGRATIONS_DIR = path.resolve(__dirname, '../api/migrations');

/** Comprueba la conexión con MySQL y mide la latencia. Nunca lanza errores. */
async function checkDatabase() {
  const startedAt = process.hrtime.bigint();
  try {
    await sequelize.authenticate({ logging: false });
    const latencyMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    return { status: 'up', latencyMs: Math.round(latencyMs * 10) / 10 };
  } catch (err) {
    return { status: 'down', error: config.isProduction ? undefined : err.message };
  }
}

/** Estado general del servicio. `ok` solo si todas las dependencias responden. */
async function getStatus() {
  const database = await checkDatabase();
  return {
    status: database.status === 'up' ? 'ok' : 'degraded',
    service: config.app.name,
    environment: config.env,
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
    dependencies: { database },
  };
}

/**
 * Migraciones (Fase 30, 30.2): las del código que no están aplicadas en la
 * base. Si faltan, la API no está lista (se desplegó sin migrar).
 */
async function checkMigrations() {
  try {
    const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.js')).sort();
    // La tabla la define config.js (migrationStorageTableName: sequelize_meta).
    const table = require('../api/config/config')[config.env]?.migrationStorageTableName ?? 'SequelizeMeta';
    const [rows] = await sequelize.query(`SELECT name FROM \`${table}\``, { logging: false });
    const applied = new Set(rows.map((r) => r.name));
    const pending = files.filter((f) => !applied.has(f));
    return { status: pending.length ? 'pending' : 'up', applied: applied.size, pending: config.isProduction ? pending.length : pending };
  } catch (err) {
    return { status: 'down', error: config.isProduction ? undefined : err.message };
  }
}

/** Vivo: el proceso responde (no toca la base; para el supervisor). */
function getLiveness() {
  return { status: 'ok', uptimeSeconds: Math.round(process.uptime()), timestamp: new Date().toISOString() };
}

/** Listo: base de datos arriba y todas las migraciones aplicadas. */
async function getReadiness() {
  const database = await checkDatabase();
  // Por module.exports para poder simularla en las pruebas.
  const migrations = database.status === 'up' ? await module.exports.checkMigrations() : { status: 'unknown' };
  const ready = database.status === 'up' && migrations.status === 'up';
  return { status: ready ? 'ready' : 'not_ready', timestamp: new Date().toISOString(), dependencies: { database, migrations } };
}

module.exports = { getStatus, checkDatabase, checkMigrations, getLiveness, getReadiness };
