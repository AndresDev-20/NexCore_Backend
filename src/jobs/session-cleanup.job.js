'use strict';

/**
 * Limpieza de sesiones (refresh_tokens).
 *
 * Borra las sesiones que vencieron o fueron revocadas hace más de
 * SESSION_RETENTION_DAYS días (30 por defecto). Se conservan ese tiempo para
 * poder detectar la reutilización de tokens robados y para revisión.
 *
 * - Se programa sola al arrancar el servidor (cada 6 horas).
 * - Manual: npm run jobs:sessions-cleanup
 */
const { Op } = require('sequelize');
const config = require('../config/env');
const { RefreshToken } = require('../api/models');

const INTERVAL_MS = 6 * 60 * 60 * 1000;

async function runSessionCleanup(now = new Date()) {
  const cutoff = new Date(now.getTime() - config.jobs.sessionRetentionDays * 24 * 60 * 60 * 1000);
  return RefreshToken.destroy({
    where: {
      [Op.or]: [{ expiresAt: { [Op.lt]: cutoff } }, { revokedAt: { [Op.lt]: cutoff } }],
    },
  });
}

async function safeRun(logger) {
  try {
    const deleted = await runSessionCleanup();
    if (deleted > 0) logger.log(`[jobs] Limpieza de sesiones: ${deleted} eliminadas`);
  } catch (error) {
    logger.error('[jobs] Error en la limpieza de sesiones:', error.message);
  }
}

/** Programa la limpieza. Devuelve una función para detenerla (apagado ordenado). */
function scheduleSessionCleanup(logger = console) {
  const firstRun = setTimeout(() => safeRun(logger), 60 * 1000);
  const interval = setInterval(() => safeRun(logger), INTERVAL_MS);
  firstRun.unref();
  interval.unref();
  return () => {
    clearTimeout(firstRun);
    clearInterval(interval);
  };
}

// Ejecución manual: node src/jobs/session-cleanup.job.js
if (require.main === module) {
  const { sequelize } = require('../api/models');
  runSessionCleanup()
    .then((deleted) => console.log(`Sesiones eliminadas: ${deleted}`))
    .catch((error) => {
      console.error('Error:', error.message);
      process.exitCode = 1;
    })
    .finally(() => sequelize.close());
}

module.exports = { runSessionCleanup, scheduleSessionCleanup };
