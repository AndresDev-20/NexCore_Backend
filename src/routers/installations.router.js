'use strict';

const { Router } = require('express');
const controller = require('../controllers/installations.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/installation.validator');

/**
 * /installations — despliegues de los productos (Fase 23).
 * Leer: products.read. Crear, editar, rotar el secreto y revocar: products.manage.
 * Las credenciales se muestran una sola vez (al crear y al rotar).
 */
const router = Router();
router.use(authenticate());
router.get('/', authorize('products.read'), validate(rules.listInstallationsRules), controller.list);
router.get('/:id', authorize('products.read'), validate(rules.idRules), controller.show);
router.post('/', authorize('products.manage'), validate(rules.createInstallationRules), controller.create);
router.patch('/:id', authorize('products.manage'), validate(rules.updateInstallationRules), controller.update);
router.post('/:id/rotate-secret', authorize('products.manage'), validate(rules.idRules), controller.rotateSecret);
router.post('/:id/revoke', authorize('products.manage'), validate(rules.revokeRules), controller.revoke);
// Avisos (webhooks) enviados a la instalación y reintento manual de uno fallido.
router.get('/:id/webhooks', authorize('products.read'), validate(rules.webhooksRules), controller.webhooks);
router.post('/:id/webhooks/:deliveryId/retry', authorize('products.manage'), validate(rules.retryWebhookRules), controller.retryWebhook);

module.exports = router;
