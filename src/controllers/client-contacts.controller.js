'use strict';

const contactService = require('../services/client-contact.service');
const { actorFromRequest } = require('../services/audit.service');
const { sendSuccess, sendCreated } = require('../utils/response');

/** GET /clients/:clientId/contacts */
async function listByClient(req, res) {
  return sendSuccess(res, await contactService.listByClient(req.auth.companyId, req.validated.clientId));
}

/** POST /clients/:clientId/contacts */
async function create(req, res) {
  const { clientId, ...data } = req.validated;
  return sendCreated(res, await contactService.create(req.auth.companyId, clientId, data, actorFromRequest(req)));
}

/** PATCH /contacts/:id */
async function update(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await contactService.update(req.auth.companyId, id, data, actorFromRequest(req)));
}

/** DELETE /contacts/:id → { deleted, newPrimaryContactId } */
async function remove(req, res) {
  return sendSuccess(res, await contactService.remove(req.auth.companyId, req.validated.id, actorFromRequest(req)));
}

module.exports = { listByClient, create, update, remove };
