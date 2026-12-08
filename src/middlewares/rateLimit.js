'use strict';

/**
 * Límites de peticiones por IP (express-rate-limit, memoria del proceso).
 *
 * - apiLimiter:   toda la API. Frena abusos y scripts descontrolados.
 * - loginLimiter: /auth/login y /auth/change-password. Complementa el bloqueo
 *   por cuenta: este frena a quien prueba MUCHAS cuentas desde una misma IP.
 *
 * Importante en producción: detrás de Nginx hay que poner TRUST_PROXY=1 para
 * que la IP sea la del cliente y no la del proxy.
 *
 * Nota: el contador vive en memoria. Si algún día se ejecuta la API en varios
 * procesos (PM2 en modo cluster), habrá que usar un almacén compartido (Redis).
 */
const { rateLimit } = require('express-rate-limit');
const config = require('../config/env');

function createRateLimiter({ windowMs, limit, message, enabledInTest = false }) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7', // RateLimit-* y Retry-After
    legacyHeaders: false,
    skip: () => config.isTest && !enabledInTest,
    handler: (req, res, next, options) => {
      res.status(options.statusCode).json({
        success: false,
        error: { code: 'RATE_LIMITED', message },
      });
    },
  });
}

const apiLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  limit: config.rateLimit.apiPerMinute,
  message: 'Demasiadas solicitudes. Espera un momento e inténtalo de nuevo.',
});

const loginLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  limit: config.rateLimit.loginPer15Min,
  message: 'Demasiados intentos de inicio de sesión desde esta red. Intenta de nuevo en 15 minutos.',
});

module.exports = { createRateLimiter, apiLimiter, loginLimiter };
