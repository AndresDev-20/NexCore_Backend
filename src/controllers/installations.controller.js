'use strict';

/** Instalaciones de los productos, uso interno (Fase 23, tarea 23.2). */
const installationService = require('../services/installation.service');
const webhooks = require('../services/license-webhook.service');
const { actorFromRequest } = require('../services/audit.service');
const { sendSuccess, sendCreated, sendPaginated } = require('../utils/response');

/** Las respuestas con credenciales no se guardan en ningún caché. */
const noStore = (res) => res.set('Cache-Control', 'no-store');

async function list(req, res) {
  const { rows, meta } = await installationService.list(req.auth.companyId, req.validated);
  return sendPaginated(res, rows, meta);
}

async function show(req, res) {
  return sendSuccess(res, await installationService.getById(req.auth.companyId, req.validated.id));
}

/** 201 { installation, credentials } — el secreto solo viaja en esta respuesta. */
async function create(req, res) {
  noStore(res);
  return sendCreated(res, await installationService.create(req.auth.companyId, req.validated, actorFromRequest(req)));
}

async function update(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await installationService.update(req.auth.companyId, id, data, actorFromRequest(req)));
}

async function rotateSecret(req, res) {
  noStore(res);
  return sendSuccess(res, await installationService.rotateSecret(req.auth.companyId, req.validated.id, actorFromRequest(req)));
}

async function revoke(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await installationService.revoke(req.auth.companyId, id, data, actorFromRequest(req)));
}

async function listWebhooks(req, res) {
  const { id, ...filters } = req.validated;
  const { rows, meta } = await webhooks.list(req.auth.companyId, id, filters);
  return sendPaginated(res, rows, meta);
}

async function retryWebhook(req, res) {
  return sendSuccess(res, await webhooks.retry(req.auth.companyId, req.validated.id, req.validated.deliveryId));
}

module.exports = { list, show, create, update, rotateSecret, revoke, webhooks: listWebhooks, retryWebhook };
