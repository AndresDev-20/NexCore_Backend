'use strict';

/** Pagos y su aplicación (Fase 13, tarea 13.4). */
const AppError = require('../utils/AppError');
const { hasPermission } = require('../middlewares/authorize');
const service = require('../services/payment.service');
const { actorFromRequest } = require('../services/audit.service');
const { sendSuccess, sendCreated, sendNoContent, sendPaginated } = require('../utils/response');

async function list(req, res) {
  const { rows, meta } = await service.list(req.auth.companyId, req.validated);
  return sendPaginated(res, rows, meta);
}

async function show(req, res) {
  return sendSuccess(res, await service.getById(req.auth.companyId, req.validated.id));
}

/** Con `confirm: true` registra y confirma en un paso: exige también finance.approve. */
async function create(req, res) {
  const { confirm: confirmNow, ...data } = req.validated;
  if (confirmNow && !(await hasPermission(req, 'finance.approve'))) {
    throw AppError.forbidden('Puedes guardar el borrador, pero confirmar requiere el permiso finance.approve');
  }
  return sendCreated(res, await service.create(req.auth.companyId, data, actorFromRequest(req), { confirm: Boolean(confirmNow) }));
}

async function update(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await service.update(req.auth.companyId, id, data, actorFromRequest(req)));
}

async function remove(req, res) {
  await service.removeDraft(req.auth.companyId, req.validated.id, actorFromRequest(req));
  return sendNoContent(res);
}

async function confirm(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await service.confirm(req.auth.companyId, id, data, actorFromRequest(req)));
}

async function allocate(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await service.allocate(req.auth.companyId, id, data, actorFromRequest(req)));
}

async function voidOne(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await service.voidPayment(req.auth.companyId, id, data, actorFromRequest(req)));
}

async function recordPaidExpense(req, res) {
  return sendCreated(res, await service.recordPaidExpense(req.auth.companyId, req.validated, actorFromRequest(req)));
}

module.exports = { list, show, create, update, remove, confirm, allocate, voidOne, recordPaidExpense };
