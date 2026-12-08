'use strict';

/** Cobros recurrentes (Fase 17, tarea 17.3). */
const chargeService = require('../services/recurring-charge.service');
const { actorFromRequest } = require('../services/audit.service');
const { sendSuccess } = require('../utils/response');

/** GET /recurring-charges/preview?until= — qué se generaría (no escribe nada). */
async function preview(req, res) {
  return sendSuccess(res, await chargeService.preview(req.auth.companyId, req.validated));
}

/** POST /recurring-charges/generate { until? } — crea los cobros en borrador. */
async function generate(req, res) {
  return sendSuccess(res, await chargeService.generate(req.auth.companyId, req.validated, actorFromRequest(req)));
}

module.exports = { preview, generate };
