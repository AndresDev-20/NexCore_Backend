'use strict';

/** Gastos personales: retiros del dueño (Fase 31, tarea 31.1). */
const service = require('../services/owner-withdrawal.service');
const { actorFromRequest } = require('../services/audit.service');
const { sendSuccess, sendCreated, sendPaginated } = require('../utils/response');

async function list(req, res) {
  const { rows, meta } = await service.list(req.auth.companyId, req.validated);
  return sendPaginated(res, rows, meta);
}

async function show(req, res) {
  return sendSuccess(res, await service.getById(req.auth.companyId, req.validated.id));
}

async function create(req, res) {
  return sendCreated(res, await service.create(req.auth.companyId, req.validated, actorFromRequest(req)));
}

async function voidOne(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await service.voidWithdrawal(req.auth.companyId, id, data, actorFromRequest(req)));
}

module.exports = { list, show, create, voidOne };
