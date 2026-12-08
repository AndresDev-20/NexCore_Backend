'use strict';

/** Licencias (Fase 23, tarea 23.3). */
const licenseService = require('../services/license.service');
const signing = require('../services/license-signing.service');
const licenseStatus = require('../services/license-status.service');
const webhooks = require('../services/license-webhook.service');
const config = require('../config/env');
const { actorFromRequest } = require('../services/audit.service');
const { sendSuccess, sendCreated, sendPaginated } = require('../utils/response');

async function list(req, res) {
  const { rows, meta } = await licenseService.list(req.auth.companyId, req.validated);
  return sendPaginated(res, rows, meta);
}

async function show(req, res) {
  return sendSuccess(res, await licenseService.getById(req.auth.companyId, req.validated.id));
}

async function activate(req, res) {
  return sendCreated(res, await licenseService.activate(req.auth.companyId, req.validated, actorFromRequest(req)));
}

/** Acciones sobre una licencia: subscribe, changePlan, suspend, reactivate, cancel. */
const action = (name) =>
  async function licenseAction(req, res) {
    const { id, ...data } = req.validated;
    return sendSuccess(res, await licenseService[name](req.auth.companyId, id, data, actorFromRequest(req)));
  };

/** GET /licenses/public-key — llave para NEXCORE_LICENSE_PUBLIC_KEY de los productos. */
async function publicKey(req, res) {
  return sendSuccess(res, signing.publicKeyInfo());
}

/** POST /licenses/evaluate — revisa ya los estados por pagos de la empresa. */
async function evaluate(req, res) {
  const result = await licenseStatus.runForCompany(req.auth.companyId);
  // Envía de inmediato los avisos que hayan resultado (en pruebas se envían a mano).
  if (!config.isTest) setImmediate(() => webhooks.processPending().catch(() => {}));
  return sendSuccess(res, result);
}

module.exports = {
  evaluate,
  list,
  show,
  activate,
  subscribe: action('subscribe'),
  changePlan: action('changePlan'),
  suspend: action('suspend'),
  reactivate: action('reactivate'),
  cancel: action('cancel'),
  publicKey,
};
