'use strict';

/** API para los productos de Nexoon (Fase 23). Autenticada con la instalación, no con usuarios. */
const integrationService = require('../services/integration.service');
const licenseService = require('../services/license.service');
const { sendSuccess, sendNoContent } = require('../utils/response');

/**
 * PUT /integrations/manifest — el cuerpo ES el manifiesto. Se pasa completo
 * (req.body) porque el servicio lo valida campo por campo según el contrato.
 */
async function putManifest(req, res) {
  return sendSuccess(res, await integrationService.receiveManifest(req.installation, req.body, req));
}

/** POST /integrations/heartbeat → 204 */
async function heartbeat(req, res) {
  await integrationService.heartbeat(req.installation, req.validated);
  return sendNoContent(res);
}

/** GET /integrations/licenses → { token } (JWT EdDSA, vence en 72 horas). */
async function licenses(req, res) {
  res.set('Cache-Control', 'no-store');
  return sendSuccess(res, await licenseService.tokenFor(req.installation));
}

module.exports = { putManifest, heartbeat, licenses };
