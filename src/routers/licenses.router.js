'use strict';

const { Router } = require('express');
const controller = require('../controllers/licenses.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/license.validator');

/**
 * /licenses — el plan de cada cliente en cada producto (Fase 23).
 * Leer: licenses.read. Activar, suscribir, cambiar plan, suspender,
 * reactivar y cancelar: licenses.manage (activar una licencia paga crea su
 * contrato y su servicio recurrente en la misma operación).
 * Llave pública de firma: products.read. Revisar estados por pagos ahora: licenses.manage.
 */
const router = Router();
router.use(authenticate());
router.get('/public-key', authorize('products.read'), controller.publicKey);
// Revisar ya los estados por pagos (lo mismo que el proceso de cada hora).
router.post('/evaluate', authorize('licenses.manage'), controller.evaluate);
router.get('/', authorize('licenses.read'), validate(rules.listLicensesRules), controller.list);
router.get('/:id', authorize('licenses.read'), validate(rules.idRules), controller.show);
router.post('/', authorize('licenses.manage'), validate(rules.activateRules), controller.activate);
router.post('/:id/subscribe', authorize('licenses.manage'), validate(rules.subscribeRules), controller.subscribe);
router.post('/:id/change-plan', authorize('licenses.manage'), validate(rules.changePlanRules), controller.changePlan);
router.post('/:id/suspend', authorize('licenses.manage'), validate(rules.suspendRules), controller.suspend);
router.post('/:id/reactivate', authorize('licenses.manage'), validate(rules.reactivateRules), controller.reactivate);
router.post('/:id/cancel', authorize('licenses.manage'), validate(rules.cancelRules), controller.cancel);

module.exports = router;
