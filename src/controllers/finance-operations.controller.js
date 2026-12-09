'use strict';

/** Traslados, saldos, movimientos y resumen financiero (Fase 13, tarea 13.5). */
const transferService = require('../services/account-transfer.service');
const summaryService = require('../services/finance-summary.service');
const { actorFromRequest } = require('../services/audit.service');
const { sendSuccess, sendCreated, sendPaginated } = require('../utils/response');
const { hasPermission } = require('../middlewares/authorize');

async function listTransfers(req, res) {
  const { rows, meta } = await transferService.list(req.auth.companyId, req.validated);
  return sendPaginated(res, rows, meta);
}

async function showTransfer(req, res) {
  return sendSuccess(res, await transferService.getById(req.auth.companyId, req.validated.id));
}

async function createTransfer(req, res) {
  return sendCreated(res, await transferService.create(req.auth.companyId, req.validated, actorFromRequest(req)));
}

async function voidTransfer(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await transferService.voidTransfer(req.auth.companyId, id, data, actorFromRequest(req)));
}

async function balances(req, res) {
  return sendSuccess(res, await summaryService.balances(req.auth.companyId, req.validated));
}

async function movements(req, res) {
  const { id, ...period } = req.validated;
  // El detalle de los retiros del dueño (en qué se gastó) solo con finance.personal (Fase 31).
  const [canSeePersonal, canSeeCoffee] = await Promise.all([hasPermission(req, 'finance.personal'), hasPermission(req, 'coffee.read')]);
  return sendSuccess(res, await summaryService.movements(req.auth.companyId, id, period, { canSeePersonal, canSeeCoffee }));
}

async function summary(req, res) {
  return sendSuccess(res, await summaryService.summary(req.auth.companyId, req.validated));
}

async function clientSummary(req, res) {
  return sendSuccess(res, await summaryService.clientSummary(req.auth.companyId, req.validated.id));
}

async function projectSummary(req, res) {
  return sendSuccess(res, await summaryService.projectSummary(req.auth.companyId, req.validated.id));
}

module.exports = { listTransfers, showTransfer, createTransfer, voidTransfer, balances, movements, summary, clientSummary, projectSummary };
