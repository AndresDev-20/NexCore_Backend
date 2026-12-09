'use strict';

/** Ventas de proyectos (Fase 32, tarea 32.1). */
const service = require('../services/project-sale.service');
const { actorFromRequest } = require('../services/audit.service');
const { hasPermission } = require('../middlewares/authorize');
const { sendSuccess, sendCreated, sendPaginated } = require('../utils/response');

async function list(req, res) {
  const { rows, meta } = await service.list(req.auth.companyId, req.validated);
  return sendPaginated(res, rows, meta);
}

async function show(req, res) {
  return sendSuccess(res, await service.getById(req.auth.companyId, req.validated.id));
}

async function create(req, res) {
  // matchedData (includeOptionals) arma `recurring` con campos vacíos aunque no llegue: solo cuenta si trae datos.
  const { recurring, ...data } = req.validated;
  if (recurring && Object.values(recurring).some((v) => v !== undefined && v !== null)) data.recurring = recurring;
  const canCreateContracts = await hasPermission(req, 'contracts.create');
  return sendCreated(res, await service.create(req.auth.companyId, data, actorFromRequest(req), { canCreateContracts }));
}

async function update(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await service.update(req.auth.companyId, id, data, actorFromRequest(req)));
}

async function deliver(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await service.deliver(req.auth.companyId, id, data, actorFromRequest(req)));
}

async function addInstallments(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await service.addInstallments(req.auth.companyId, id, data, actorFromRequest(req)));
}

async function cancel(req, res) {
  const { id, ...data } = req.validated;
  const canVoid = await hasPermission(req, 'finance.void');
  return sendSuccess(res, await service.cancel(req.auth.companyId, id, data, actorFromRequest(req), { canVoid }));
}

module.exports = { list, show, create, update, deliver, addInstallments, cancel };
