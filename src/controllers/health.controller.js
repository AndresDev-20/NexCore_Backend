'use strict';

const healthService = require('../services/health.service');
const { sendSuccess } = require('../utils/response');

/**
 * GET /api/v1/health
 * 200 si la API y MySQL responden; 503 si alguna dependencia está caída
 * (así Nginx o un monitor externo pueden detectar la falla).
 */
async function getHealth(req, res) {
  const status = await healthService.getStatus();
  return sendSuccess(res, status, { statusCode: status.status === 'ok' ? 200 : 503 });
}

/** GET /api/v1/health/live — 200 mientras el proceso responda (Fase 30). */
function getLive(req, res) {
  return sendSuccess(res, healthService.getLiveness());
}

/**
 * GET /api/v1/health/ready — 200 si MySQL responde y no falta ninguna
 * migración; 503 si no (p. ej. se desplegó el código sin migrar).
 */
async function getReady(req, res) {
  const status = await healthService.getReadiness();
  return sendSuccess(res, status, { statusCode: status.status === 'ready' ? 200 : 503 });
}

module.exports = { getHealth, getLive, getReady };
