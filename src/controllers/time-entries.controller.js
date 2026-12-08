'use strict';

/** Registro de horas (Fase 19, tarea 19.3). */
const service = require('../services/time-entry.service');
const { hasPermission } = require('../middlewares/authorize');
const { actorFromRequest } = require('../services/audit.service');
const { accessFromRequest } = require('../services/project-access.service');
const { sendSuccess, sendCreated, sendPaginated, sendNoContent } = require('../utils/response');

/** Actor con alcance de proyectos, si gestiona proyectos y si ve costos. */
const actor = async (req) => ({
  ...actorFromRequest(req),
  ...accessFromRequest(req),
  canManageProjects: await hasPermission(req, 'projects.update'),
  canSeeCosts: await hasPermission(req, 'team.costs'),
});

async function list(req, res) {
  const { rows, meta } = await service.list(req.auth.companyId, req.validated, await actor(req));
  return sendPaginated(res, rows, meta);
}

async function summary(req, res) {
  return sendSuccess(res, await service.summary(req.auth.companyId, req.validated, await actor(req)));
}

async function show(req, res) {
  return sendSuccess(res, await service.getById(req.auth.companyId, req.validated.id, await actor(req)));
}

async function create(req, res) {
  return sendCreated(res, await service.create(req.auth.companyId, req.validated, await actor(req)));
}

async function update(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await service.update(req.auth.companyId, id, data, await actor(req)));
}

async function remove(req, res) {
  await service.remove(req.auth.companyId, req.validated.id, await actor(req));
  return sendNoContent(res);
}

module.exports = { list, summary, show, create, update, remove };
