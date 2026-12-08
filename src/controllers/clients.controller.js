'use strict';

const clientService = require('../services/client.service');
const { actorFromRequest } = require('../services/audit.service');
const { sendSuccess, sendCreated, sendPaginated } = require('../utils/response');

/** GET /clients */
async function list(req, res) {
  const { rows, meta } = await clientService.list(req.auth.companyId, req.validated);
  return sendPaginated(res, rows, meta);
}

/** GET /clients/:id */
async function show(req, res) {
  return sendSuccess(res, await clientService.getById(req.auth.companyId, req.validated.id));
}

/** POST /clients */
async function create(req, res) {
  return sendCreated(res, await clientService.create(req.auth.companyId, req.validated, actorFromRequest(req)));
}

/** PATCH /clients/:id */
async function update(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await clientService.update(req.auth.companyId, id, data, actorFromRequest(req)));
}

/** POST /clients/:id/archive */
async function archive(req, res) {
  return sendSuccess(
    res,
    await clientService.setArchived(req.auth.companyId, req.validated.id, true, actorFromRequest(req))
  );
}

/** POST /clients/:id/unarchive */
async function unarchive(req, res) {
  return sendSuccess(
    res,
    await clientService.setArchived(req.auth.companyId, req.validated.id, false, actorFromRequest(req))
  );
}

module.exports = { list, show, create, update, archive, unarchive };
