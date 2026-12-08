'use strict';

/**
 * Punto de entrada: verifica MySQL, abre el puerto HTTP y gestiona el
 * apagado ordenado (PM2 y Ctrl+C envían SIGINT/SIGTERM).
 */
const config = require('./config/env');
const app = require('./app');
const { sequelize } = require('./api/models');
const { scheduleSessionCleanup } = require('./jobs/session-cleanup.job');
const { scheduleReminders } = require('./jobs/reminders.job');
const { scheduleLicenses } = require('./jobs/licenses.job');
const { scheduleEmail } = require('./jobs/email.job');
const { scheduleMonitoring } = require('./jobs/monitoring.job');

let server;
let stopJobs = () => {};

async function start() {
  try {
    await sequelize.authenticate();
    const { database, host, port } = sequelize.config;
    console.log(`MySQL conectado: ${database} en ${host}:${port}`);
  } catch (err) {
    console.error(`No se pudo conectar a MySQL: ${err.message}`);
    console.error('Revisa las variables DB_* del .env y que el servicio MySQL esté activo.');
    process.exit(1);
  }

  server = app.listen(config.app.port, config.app.host, () => {
    console.log(
      `${config.app.name} escuchando en http://${config.app.host ?? 'localhost'}:${config.app.port}${config.app.apiPrefix} [${config.env}]`
    );
  });

  // Tareas programadas (en un solo proceso; ver docs/ARCHITECTURE.md).
  const stopCleanup = scheduleSessionCleanup();
  const stopReminders = scheduleReminders();
  const stopLicenses = scheduleLicenses();
  const stopEmail = scheduleEmail();
  const stopMonitoring = scheduleMonitoring();
  stopJobs = () => {
    stopCleanup();
    stopReminders();
    stopLicenses();
    stopEmail();
    stopMonitoring();
  };

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`El puerto ${config.app.port} ya está en uso. Cambia PORT en el .env.`);
    } else {
      console.error('Error al iniciar el servidor:', err);
    }
    process.exit(1);
  });
}

async function shutdown(signal) {
  console.log(`${signal} recibido. Cerrando el servidor...`);
  // Si alguna conexión queda colgada, forzar la salida.
  setTimeout(() => process.exit(1), 10_000).unref();

  stopJobs();
  if (server) await new Promise((resolve) => server.close(resolve));
  await sequelize.close();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

process.on('unhandledRejection', (reason) => {
  console.error('Promesa rechazada sin manejar:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('Excepción no capturada. El proceso se detendrá:', err);
  process.exit(1);
});

start();
