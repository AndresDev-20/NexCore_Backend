'use strict';

const { Router } = require('express');
const controller = require('../controllers/client-activities.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/client-activity.validator');

/**
 * /activities — seguimientos, reuniones y comunicaciones con clientes.
 * Leer: clients.read · Crear: clients.create · Editar, completar y eliminar:
 * clients.update (son parte del historial comercial, como los contactos).
 */
const router = Router();
router.use(authenticate());

router.get('/', authorize('clients.read'), validate(rules.listActivitiesRules), controller.list);
router.get('/:id', authorize('clients.read'), validate(rules.activityIdRules), controller.show);
router.post('/', authorize('clients.create'), validate(rules.createActivityRules), controller.create);
router.patch('/:id', authorize('clients.update'), validate(rules.updateActivityRules), controller.update);
router.post('/:id/complete', authorize('clients.update'), validate(rules.completeActivityRules), controller.complete);
router.delete('/:id', authorize('clients.update'), validate(rules.activityIdRules), controller.remove);

module.exports = router;
