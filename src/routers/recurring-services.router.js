'use strict';

const { Router } = require('express');
const controller = require('../controllers/recurring-services.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/recurring-service.validator');

/**
 * /recurring-services — servicios recurrentes de los contratos.
 * Leer: contracts.read · Editar, pausar, reanudar y terminar: contracts.update.
 * Se crean desde el contrato (POST /contracts/:id/services). No se borran.
 */
const router = Router();
router.use(authenticate());
router.get('/', authorize('contracts.read'), validate(rules.listServicesRules), controller.list);
router.get('/:id', authorize('contracts.read'), validate(rules.idRules), controller.show);
router.patch('/:id', authorize('contracts.update'), validate(rules.updateServiceRules), controller.update);
router.post('/:id/status', authorize('contracts.update'), validate(rules.serviceStatusRules), controller.changeStatus);

module.exports = router;
