'use strict';

/**
 * Procesos de licencias (Fase 23, tarea 23.4).
 *
 * - Estados por pagos: cada hora (el primero 3 minutos después de arrancar)
 *   revisa las licencias de cada empresa activa (pruebas vencidas, cobros
 *   vencidos, gracia y recuperación al pagar). Ver license-status.service.
 * - Webhooks: cada minuto envía los avisos pendientes cuyo turno llegó
 *   (reintentos a 1, 5 y 15 minutos). Ver license-webhook.service.
 * - Conexión (Fase 29): cada hora avisa las instalaciones de producción que
 *   dejaron de reportar. Ver installation-alerts.service.
 * - Manual: npm run jobs:licenses (revisa estados y conexión y envía los avisos pendientes).
 * Correrlo varias veces no duplica cambios ni avisos.
 */
const { Company } = require('../api/models');
const licenseStatus = require('../services/license-status.service');
const webhooks = require('../services/license-webhook.service');
const installationAlerts = require('../services/installation-alerts.service');

const STATUS_INTERVAL_MS = 60 * 60 * 1000;
const WEBHOOK_INTERVAL_MS = 60 * 1000;

async function runLicenseStatuses() {
  const companies = await Company.findAll({ where: { status: 'active' }, attributes: ['id'] });
  const totals = { checked: 0, pastDue: 0, suspended: 0, recovered: 0 };
  for (const company of companies) {
    const result = await licenseStatus.runForCompany(company.id);
    for (const key of Object.keys(totals)) totals[key] += result[key];
  }
  return totals;
}

async function safe(label, work, logger) {
  try {
    const result = await work();
    const changed = Object.entries(result).some(([key, value]) => key !== 'checked' && value > 0);
    if (changed) logger.log(`[jobs] ${label}:`, result);
  } catch (error) {
    logger.error(`[jobs] Error en ${label}:`, error.message);
  }
}

/** Programa ambos procesos. Devuelve una función para detenerlos (apagado ordenado). */
function scheduleLicenses(logger = console) {
  const timers = [
    setTimeout(() => safe('licencias', runLicenseStatuses, logger), 3 * 60 * 1000),
    setInterval(() => safe('licencias', runLicenseStatuses, logger), STATUS_INTERVAL_MS),
    setTimeout(() => safe('conexión de instalaciones', () => installationAlerts.checkAllOffline(), logger), 4 * 60 * 1000),
    setInterval(() => safe('conexión de instalaciones', () => installationAlerts.checkAllOffline(), logger), STATUS_INTERVAL_MS),
    setInterval(() => safe('webhooks de licencias', () => webhooks.processPending(), logger), WEBHOOK_INTERVAL_MS),
  ];
  timers.forEach((timer) => timer.unref());
  return () => timers.forEach((timer) => clearInterval(timer));
}

// Ejecución manual: npm run jobs:licenses
if (require.main === module) {
  const { sequelize } = require('../api/models');
  (async () => {
    console.log('Licencias:', await runLicenseStatuses());
    console.log('Instalaciones sin conexión:', await installationAlerts.checkAllOffline());
    console.log('Webhooks:', await webhooks.processPending());
  })()
    .catch((error) => {
      console.error('Error:', error.message);
      process.exitCode = 1;
    })
    .finally(() => sequelize.close());
}

module.exports = { runLicenseStatuses, scheduleLicenses };
