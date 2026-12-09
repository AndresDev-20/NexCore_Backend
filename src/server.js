'use strict';

/**
 * Punto de entrada: arranca NexCore (lifecycle.js) y gestiona el apagado
 * ordenado (PM2 y Ctrl+C envían SIGINT/SIGTERM). Registros: utils/logger.js.
 */
const config = require('./config/env');
const logger = require('./utils/logger');
const { start } = require('./lifecycle');

const FORCE_EXIT_MS = 10_000;
let instance = null;

async function main() {
  try {
    instance = await start();
  } catch (err) {
    if (err.code === 'EADDRINUSE') logger.error(`El puerto ${config.app.port} ya está en uso. Cambia PORT en el .env.`);
    else if (err.name?.startsWith('Sequelize')) logger.error(`No se pudo conectar a MySQL: ${err.message}. Revisa las variables DB_* del .env.`);
    else logger.error('No se pudo iniciar el servidor', err);
    process.exit(1);
  }
}

async function shutdown(signal) {
  // Si algo queda colgado, forzar la salida.
  setTimeout(() => {
    logger.error(`El apagado tardó más de ${FORCE_EXIT_MS / 1000} s: salida forzada`, { type: 'shutdown' });
    process.exit(1);
  }, FORCE_EXIT_MS).unref();
  try {
    if (instance) await instance.stop(signal);
    process.exit(0);
  } catch (err) {
    logger.error('Error al cerrar', err, { type: 'shutdown' });
    process.exit(1);
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

process.on('unhandledRejection', (reason) => {
  logger.error('Promesa rechazada sin manejar', reason instanceof Error ? reason : { reason: String(reason) });
});

process.on('uncaughtException', (err) => {
  logger.error('Excepción no capturada: el proceso se detendrá', err);
  process.exit(1);
});

main();
