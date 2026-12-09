'use strict';

/**
 * Arranque y apagado del servidor (Fase 30, tarea 30.2), separado de
 * server.js para poder probarlo.
 *
 * Al arrancar: MySQL, revisión de la configuración en producción (carpeta de
 * documentos escribible —si no, no arranca—; avisos si falta TRUST_PROXY o
 * hay migraciones sin aplicar), puerto y tareas programadas.
 * Al apagar (SIGTERM de PM2, Ctrl+C): deja de aceptar conexiones, termina las
 * peticiones en curso, detiene las tareas y cierra MySQL; si algo se cuelga,
 * sale a los 10 s.
 */
const fs = require('node:fs');
const config = require('./config/env');
const app = require('./app');
const logger = require('./utils/logger');
const { sequelize } = require('./api/models');
const health = require('./services/health.service');

/** Problemas de la configuración de producción: { errors, warnings }. */
async function checkRuntime() {
  const errors = [];
  const warnings = [];
  try {
    fs.mkdirSync(config.storage.dir, { recursive: true });
    fs.accessSync(config.storage.dir, fs.constants.W_OK);
  } catch {
    errors.push(`La carpeta de documentos no existe o no se puede escribir: ${config.storage.dir} (STORAGE_DIR)`);
  }
  if (config.isProduction && config.app.trustProxy < 1) {
    warnings.push('TRUST_PROXY=0 detrás de Nginx: las IP de los registros y el límite de intentos verán la IP del proxy. Usa TRUST_PROXY=1.');
  }
  const migrations = await health.checkMigrations();
  if (migrations.status === 'pending') {
    warnings.push(`Hay migraciones sin aplicar (${Array.isArray(migrations.pending) ? migrations.pending.length : migrations.pending}): ejecuta npm run db:migrate. /health/ready responde 503 hasta entonces.`);
  }
  return { errors, warnings };
}

function startJobs() {
  const jobs = [
    require('./jobs/session-cleanup.job').scheduleSessionCleanup,
    require('./jobs/reminders.job').scheduleReminders,
    require('./jobs/licenses.job').scheduleLicenses,
    require('./jobs/email.job').scheduleEmail,
    require('./jobs/monitoring.job').scheduleMonitoring,
  ].map((schedule) => schedule(logger));
  return () => jobs.forEach((stop) => stop());
}

/**
 * Arranca. options: { port, host, jobs } (por defecto los del .env y con
 * tareas). Devuelve { server, stop(signal) }.
 */
async function start({ port = config.app.port, host = config.app.host, jobs = true } = {}) {
  await sequelize.authenticate();
  const { database, host: dbHost, port: dbPort } = sequelize.config;
  logger.info(`MySQL conectado: ${database} en ${dbHost}:${dbPort}`, { type: 'startup', database });

  const runtime = await checkRuntime();
  runtime.warnings.forEach((message) => logger.warn(message, { type: 'config' }));
  if (runtime.errors.length) {
    runtime.errors.forEach((message) => logger.error(message, { type: 'config' }));
    throw new Error('La configuración no es válida para arrancar');
  }

  const server = await new Promise((resolve, reject) => {
    const s = app.listen(port, host, () => resolve(s));
    s.once('error', reject);
  });
  const address = server.address();
  logger.info(`${config.app.name} escuchando en http://${host ?? 'localhost'}:${address.port}${config.app.apiPrefix} [${config.env}]`, { type: 'startup', port: address.port });

  const stopJobs = jobs ? startJobs() : () => {};
  let stopping = null;

  /** Apagado ordenado; devuelve una promesa que se cumple al terminar. */
  function stop(signal = 'stop') {
    if (stopping) return stopping;
    stopping = (async () => {
      logger.info(`${signal} recibido: cerrando el servidor`, { type: 'shutdown' });
      stopJobs();
      // Deja de aceptar conexiones; las peticiones en curso terminan. Las
      // conexiones inactivas (keep-alive) se cierran ya.
      const closed = new Promise((resolve) => server.close(resolve));
      server.closeIdleConnections?.();
      await closed;
      await sequelize.close();
      logger.info('Servidor cerrado', { type: 'shutdown' });
    })();
    return stopping;
  }

  return { server, stop };
}

module.exports = { start, checkRuntime };
