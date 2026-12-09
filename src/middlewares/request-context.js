'use strict';

/**
 * Identificador por petición y registro HTTP (Fase 30, tarea 30.2).
 * - X-Request-Id: se respeta el que llega (Nginx, un monitor) si es seguro;
 *   si no, uno nuevo. Viaja en la respuesta y en cada línea de registro, así
 *   un error que reporta un usuario se encuentra en `pm2 logs`.
 * - En producción, una línea JSON por petición al terminar: método, ruta SIN
 *   la consulta (puede llevar búsquedas con nombres), estado, duración, IP y
 *   el id del usuario (no su nombre ni su correo). La salud solo si falla.
 */
const { randomUUID } = require('node:crypto');
const config = require('../config/env');
const logger = require('../utils/logger');

const SAFE_ID = /^[A-Za-z0-9._-]{8,64}$/;

function requestContext(req, res, next) {
  const incoming = req.get('x-request-id');
  req.id = incoming && SAFE_ID.test(incoming) ? incoming : randomUUID();
  res.set('X-Request-Id', req.id);

  if (logger.isJson && !config.isTest) {
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const path = req.originalUrl.split('?')[0];
      if (path.endsWith('/health') && res.statusCode < 400) return;
      logger.info('http', {
        type: 'http',
        requestId: req.id,
        method: req.method,
        path,
        status: res.statusCode,
        durationMs: Math.round(Number(process.hrtime.bigint() - started) / 1e5) / 10,
        ip: req.ip,
        userId: req.auth?.userId ?? null,
      });
    });
  }
  next();
}

module.exports = requestContext;
