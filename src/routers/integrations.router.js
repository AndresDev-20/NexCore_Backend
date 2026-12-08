'use strict';

const { Router } = require('express');
const controller = require('../controllers/integrations.controller');
const authenticateInstallation = require('../middlewares/authenticate-installation');
const validate = require('../middlewares/validate');
const rules = require('../validators/installation.validator');

/**
 * /integrations — API para los productos (contrato v1, LICENSING_CONTRACT.md).
 * Autenticación: `Authorization: Bearer <INSTALLATION_ID>.<INSTALLATION_SECRET>`
 * (no usa usuarios ni permisos de NexCore). La empresa sale de la instalación.
 * GET /licenses devuelve las licencias de la instalación firmadas (JWT EdDSA).
 */
const router = Router();
router.use(authenticateInstallation());
router.put('/manifest', validate(rules.manifestBodyRules), controller.putManifest);
router.post('/heartbeat', validate(rules.heartbeatRules), controller.heartbeat);
router.get('/licenses', controller.licenses);

module.exports = router;
