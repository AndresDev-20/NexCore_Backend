'use strict';

const config = require('../config/env');
const { sequelize } = require('../api/models');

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

module.exports = { getStatus, checkDatabase };
