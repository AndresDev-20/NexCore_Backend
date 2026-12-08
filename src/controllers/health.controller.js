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

module.exports = { getHealth };
