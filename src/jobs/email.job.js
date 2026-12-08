'use strict';

/**
 * Envío de correos de los avisos (Fase 29, tarea 29.3).
 *
 * Cada minuto envía los correos pendientes cuyo turno llegó (reintentos a 1,
 * 5, 30 y 120 minutos). Ver email.service. Solo se programa si el SMTP está
 * configurado; los correos enviados o fallidos se depuran con los
 * recordatorios (NOTIFICATION_RETENTION_DAYS).
 *
 * - Manual: npm run jobs:email
 * Correrlo varias veces, o en varias instancias, no envía dos veces un correo.
 */
const email = require('../services/email.service');

const INTERVAL_MS = 60 * 1000;

async function safeRun(logger) {
  try {
    const result = await email.processPending();
    if (result.sent || result.retried || result.failed) logger.log('[jobs] Correo:', result);
  } catch (error) {
    logger.error('[jobs] Error en el envío de correos:', error.message);
  }
}

/** Programa el envío. Devuelve una función para detenerlo (apagado ordenado). */
function scheduleEmail(logger = console) {
  if (!email.isEnabled()) {
    logger.log('[jobs] Correo apagado: configura SMTP_HOST en el .env para enviar avisos por correo.');
    return () => {};
  }
  const interval = setInterval(() => safeRun(logger), INTERVAL_MS);
  interval.unref();
  return () => clearInterval(interval);
}

// Ejecución manual: npm run jobs:email
if (require.main === module) {
  const { sequelize } = require('../api/models');
  email
    .processPending({ limit: 500 })
    .then((result) => console.log('Correo:', email.isEnabled() ? result : 'apagado (sin SMTP_HOST)'))
    .catch((error) => {
      console.error('Error:', error.message);
      process.exitCode = 1;
    })
    .finally(() => sequelize.close());
}

module.exports = { scheduleEmail };
