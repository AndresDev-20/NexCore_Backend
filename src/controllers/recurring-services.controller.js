'use strict';

/** Servicios recurrentes y MRR/ARR (Fase 17, tarea 17.2). */
const service = require('../services/recurring-service.service');
const { actorFromRequest } = require('../services/audit.service');
const { sendSuccess, sendCreated, sendPaginated } = require('../utils/response');

async function list(req, res) {
  const { rows, meta } = await service.list(req.auth.companyId, req.validated);
  return sendPaginated(res, rows, meta);
}

/** GET /contracts/:id/services */
async function listForContract(req, res) {
  const { id, ...filters } = req.validated;
  const { rows, meta } = await service.list(req.auth.companyId, { ...filters, contractId: id });
  return sendPaginated(res, rows, meta);
}

async function show(req, res) {
  return sendSuccess(res, await service.getById(req.auth.companyId, req.validated.id));
}

/** POST /contracts/:id/services */
async function create(req, res) {
  const { id, ...data } = req.validated;
  return sendCreated(res, await service.create(req.auth.companyId, id, data, actorFromRequest(req)));
}

async function update(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await service.update(req.auth.companyId, id, data, actorFromRequest(req)));
}

async function changeStatus(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await service.changeStatus(req.auth.companyId, id, data, actorFromRequest(req)));
}

/** GET /contracts/mrr */
async function recurringRevenue(req, res) {
  return sendSuccess(res, await service.recurringRevenue(req.auth.companyId));
}

module.exports = { list, listForContract, show, create, update, changeStatus, recurringRevenue };
