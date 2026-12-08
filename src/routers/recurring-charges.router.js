'use strict';

const { Router } = require('express');
const controller = require('../controllers/recurring-charges.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/recurring-service.validator');

/**
 * /recurring-charges — cobros de los servicios recurrentes.
 * Vista previa: contracts.read · Generar (crea cuentas por cobrar en
 * borrador): contracts.read + finance.create.
 */
const router = Router();
router.use(authenticate());
router.get('/preview', authorize('contracts.read'), validate(rules.previewChargesRules), controller.preview);
router.post('/generate', authorize('contracts.read', 'finance.create'), validate(rules.generateChargesRules), controller.generate);

module.exports = router;
