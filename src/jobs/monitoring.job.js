'use strict';

/**
 * Monitoreo (Fase 29, tarea 29.5). Dentro del servidor de la API:
 * - cada minuto: revisa los sitios cuyo turno llegó y marca los agentes que
 *   dejaron de reportar;
 * - cada hora: certificados de los dominios sin revisar en 12 horas, resumen
 *   por hora y depuración (detalle 14 días, resumen 13 meses).
 * Correrlo varias veces, o en varias instancias, no repite revisiones ni avisos.
 * - Manual: npm run jobs:monitoring
 */
const sites = require('../services/site-monitor.service');
const ssl = require('../services/ssl-monitor.service');
const servers = require('../services/server-monitor.service');
const retention = require('../services/monitoring-retention.service');

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

async function runMinute() {
  return { ...(await sites.runDueChecks()), ...(await servers.checkSilent()) };
}

async function runHourly() {
  return { ssl: await ssl.runDueChecks(), rollup: await retention.rollup(), purged: await retention.purge() };
}

async function safe(label, work, logger, shouldLog) {
  try {
    const result = await work();
    if (shouldLog(result)) logger.log(`[jobs] ${label}:`, JSON.stringify(result));
  } catch (error) {
    logger.error(`[jobs] Error en ${label}:`, error.message);
  }
}

/** Programa el monitoreo. Devuelve una función para detenerlo (apagado ordenado). */
function scheduleMonitoring(logger = console) {
  // Se registran solo los cambios: caídas, servidores sin reportar y lo depurado.
  const minuteLog = (r) => r.down > 0 || r.silent > 0;
  const hourlyLog = (r) => r.ssl.expiring > 0 || Object.values(r.purged).some((n) => n > 0);
  const timers = [
    setInterval(() => safe('monitoreo', runMinute, logger, minuteLog), MINUTE_MS),
    setTimeout(() => safe('monitoreo (cada hora)', runHourly, logger, hourlyLog), 5 * MINUTE_MS),
    setInterval(() => safe('monitoreo (cada hora)', runHourly, logger, hourlyLog), HOUR_MS),
  ];
  timers.forEach((timer) => timer.unref());
  return () => timers.forEach((timer) => clearInterval(timer));
}

// Ejecución manual: npm run jobs:monitoring
if (require.main === module) {
  const { sequelize } = require('../api/models');
  (async () => {
    console.log('Sitios y agentes:', await runMinute());
    console.log('Certificados, resumen y depuración:', await runHourly());
  })()
    .catch((error) => {
      console.error('Error:', error.message);
      process.exitCode = 1;
    })
    .finally(() => sequelize.close());
}

module.exports = { runMinute, runHourly, scheduleMonitoring };
