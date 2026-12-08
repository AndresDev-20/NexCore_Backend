'use strict';

const activityService = require('../services/client-activity.service');
const { actorFromRequest } = require('../services/audit.service');
const { sendSuccess, sendCreated, sendPaginated, sendNoContent } = require('../utils/response');

/** GET /activities (assignedTo=me usa el usuario autenticado) */
async function list(req, res) {
  const { rows, meta } = await activityService.list(req.auth.companyId, req.validated, { userId: req.auth.userId });
  return sendPaginated(res, rows, meta);
}

/** GET /activities/:id */
async function show(req, res) {
  return sendSuccess(res, await activityService.getById(req.auth.companyId, req.validated.id));
}

/** POST /activities */
async function create(req, res) {
  return sendCreated(res, await activityService.create(req.auth.companyId, req.validated, actorFromRequest(req)));
}

/** PATCH /activities/:id */
async function update(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await activityService.update(req.auth.companyId, id, data, actorFromRequest(req)));
}

/** POST /activities/:id/complete */
async function complete(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await activityService.complete(req.auth.companyId, id, data, actorFromRequest(req)));
}

/** DELETE /activities/:id */
async function remove(req, res) {
  await activityService.remove(req.auth.companyId, req.validated.id, actorFromRequest(req));
  return sendNoContent(res);
}

module.exports = { list, show, create, update, complete, remove };
