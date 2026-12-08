'use strict';

/**
 * PM2 · NexCore API (ver deploy/README.md).
 *
 *   pm2 start deploy/ecosystem.config.js     (la primera vez)
 *   pm2 reload nexcore-api --update-env      (al actualizar)
 *
 * UN solo proceso (modo fork): los procesos programados (recordatorios,
 * licencias, correo, monitoreo) corren dentro de la API. El puerto, la base
 * de datos y los secretos salen del .env, no de aquí.
 */
const path = require('node:path');

module.exports = {
  apps: [
    {
      name: 'nexcore-api',
      cwd: path.resolve(__dirname, '..'),
      script: 'src/server.js',
      exec_mode: 'fork',
      instances: 1,
      env: { NODE_ENV: 'production' },
      // Reinicio si se dispara la memoria (una exportación grande usa ≈ 450 MB).
      max_memory_restart: '700M',
      // Tiempo para el apagado ordenado (cierra procesos y la base de datos).
      kill_timeout: 10000,
      // Registros con fecha y hora.
      time: true,
      // Si se cae al arrancar varias veces seguidas, PM2 deja de insistir.
      min_uptime: '20s',
      max_restarts: 10,
    },
  ],
};
