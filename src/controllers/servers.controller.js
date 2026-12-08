'use strict';

/** Servidores y su prorrateo entre proyectos (Fase 15, tarea 15.1). */
const serverService = require('../services/server.service');
const allocationService = require('../services/server-allocation.service');
const { actorFromRequest } = require('../services/audit.service');
const { sendSuccess, sendCreated, sendPaginated } = require('../utils/response');

/** ¿Puede ver y cambiar precios de infraestructura? (infrastructure.financial) */
function canSeeCosts(req) {
  const access = req.auth.access;
  return Boolean(access?.isSuperadmin || access?.permissionSet.has('infrastructure.financial'));
}

const access = (req) => ({ canSeeCosts: canSeeCosts(req) });
const actor = (req) => ({ ...actorFromRequest(req), ...access(req) });

async function list(req, res) {
  const { rows, meta } = await serverService.list(req.auth.companyId, req.validated, access(req));
  return sendPaginated(res, rows, meta);
}

async function show(req, res) {
  return sendSuccess(res, await serverService.getById(req.auth.companyId, req.validated.id, access(req)));
}

async function create(req, res) {
  return sendCreated(res, await serverService.create(req.auth.companyId, req.validated, actor(req)));
}

async function update(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await serverService.update(req.auth.companyId, id, data, actor(req)));
}

async function allocations(req, res) {
  return sendSuccess(res, await allocationService.history(req.auth.companyId, req.validated.id));
}

async function setAllocations(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await allocationService.setPlan(req.auth.companyId, id, data, actorFromRequest(req)));
}

module.exports = { list, show, create, update, allocations, setAllocations, access, actor };
