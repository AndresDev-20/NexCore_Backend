'use strict';

/** Contratos (Fase 17, tarea 17.1). */
const contractService = require('../services/contract.service');
const insights = require('../services/contract-insights.service');
const { actorFromRequest } = require('../services/audit.service');
const { hasPermission } = require('../middlewares/authorize');
const AppError = require('../utils/AppError');
const { sendSuccess, sendCreated, sendPaginated } = require('../utils/response');

async function list(req, res) {
  const { rows, meta } = await contractService.list(req.auth.companyId, req.validated);
  return sendPaginated(res, rows, meta);
}

async function show(req, res) {
  return sendSuccess(res, await contractService.getById(req.auth.companyId, req.validated.id));
}

async function create(req, res) {
  return sendCreated(res, await contractService.create(req.auth.companyId, req.validated, actorFromRequest(req)));
}

async function update(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await contractService.update(req.auth.companyId, id, data, actorFromRequest(req)));
}

/** Activar, suspender, reanudar y terminar: contracts.update. Cancelar: contracts.delete. */
async function changeStatus(req, res) {
  const { id, ...data } = req.validated;
  if (data.status === 'cancelled' && !(await hasPermission(req, 'contracts.delete'))) {
    throw AppError.forbidden('Cancelar un contrato requiere el permiso contracts.delete');
  }
  return sendSuccess(res, await contractService.changeStatus(req.auth.companyId, id, data, actorFromRequest(req)));
}

/** GET /contracts/:id/summary (contracts.read + finance.read) */
async function summary(req, res) {
  return sendSuccess(res, await insights.summary(req.auth.companyId, req.validated.id));
}

/** GET /contracts/renewals?days=60 */
async function renewals(req, res) {
  return sendSuccess(res, await insights.renewals(req.auth.companyId, req.validated));
}

module.exports = { list, show, create, update, changeStatus, summary, renewals };
