'use strict';

const projectService = require('../services/project.service');
const { actorFromRequest } = require('../services/audit.service');
const { accessFromRequest } = require('../services/project-access.service');
const { sendSuccess, sendCreated, sendPaginated } = require('../utils/response');

/** ¿Puede ver y modificar precios del proyecto? (permiso projects.financial) */
function canSeeFinancial(req) {
  const access = req.auth.access;
  return Boolean(access?.isSuperadmin || access?.permissionSet.has('projects.financial'));
}

/**
 * Qué puede ver quien hace la petición: precios (projects.financial) y todos
 * los proyectos (projects.read_all) o solo aquellos en los que participa.
 */
const access = (req) => ({ canSeeFinancial: canSeeFinancial(req), ...accessFromRequest(req) });

const actor = (req) => ({ ...actorFromRequest(req), ...access(req) });

/** GET /projects */
async function list(req, res) {
  const { rows, meta } = await projectService.list(req.auth.companyId, req.validated, access(req));
  return sendPaginated(res, rows, meta);
}

/** GET /projects/summary */
async function summary(req, res) {
  return sendSuccess(res, await projectService.summary(req.auth.companyId, access(req)));
}

/** GET /projects/:id */
async function show(req, res) {
  return sendSuccess(res, await projectService.getById(req.auth.companyId, req.validated.id, access(req)));
}

/** POST /projects */
async function create(req, res) {
  return sendCreated(res, await projectService.create(req.auth.companyId, req.validated, actor(req)));
}

/** PATCH /projects/:id */
async function update(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await projectService.update(req.auth.companyId, id, data, actor(req)));
}

/** POST /projects/:id/status */
async function changeStatus(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await projectService.changeStatus(req.auth.companyId, id, data, actor(req)));
}

/** GET /projects/:id/status-history */
async function statusHistory(req, res) {
  return sendSuccess(res, await projectService.statusHistory(req.auth.companyId, req.validated.id, access(req)));
}

/** POST /projects/:id/archive */
async function archive(req, res) {
  return sendSuccess(res, await projectService.setArchived(req.auth.companyId, req.validated.id, true, actor(req)));
}

/** POST /projects/:id/unarchive */
async function unarchive(req, res) {
  return sendSuccess(res, await projectService.setArchived(req.auth.companyId, req.validated.id, false, actor(req)));
}

module.exports = { list, summary, show, create, update, changeStatus, statusHistory, archive, unarchive };
