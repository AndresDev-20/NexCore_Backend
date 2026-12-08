'use strict';

const opportunityService = require('../services/opportunity.service');
const { actorFromRequest } = require('../services/audit.service');
const { sendSuccess, sendCreated, sendPaginated, sendNoContent } = require('../utils/response');

/** GET /opportunities */
async function list(req, res) {
  const { rows, meta } = await opportunityService.list(req.auth.companyId, req.validated);
  return sendPaginated(res, rows, meta);
}

/** GET /opportunities/pipeline */
async function pipeline(req, res) {
  return sendSuccess(res, await opportunityService.pipeline(req.auth.companyId, req.validated));
}

/** GET /opportunities/:id */
async function show(req, res) {
  return sendSuccess(res, await opportunityService.getById(req.auth.companyId, req.validated.id));
}

/** POST /opportunities */
async function create(req, res) {
  return sendCreated(res, await opportunityService.create(req.auth.companyId, req.validated, actorFromRequest(req)));
}

/** PATCH /opportunities/:id */
async function update(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await opportunityService.update(req.auth.companyId, id, data, actorFromRequest(req)));
}

/** POST /opportunities/:id/stage */
async function changeStage(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await opportunityService.changeStage(req.auth.companyId, id, data, actorFromRequest(req)));
}

/** DELETE /opportunities/:id */
async function remove(req, res) {
  await opportunityService.remove(req.auth.companyId, req.validated.id, actorFromRequest(req));
  return sendNoContent(res);
}

module.exports = { list, pipeline, show, create, update, changeStage, remove };
