'use strict';

const { Router } = require('express');
const controller = require('../controllers/contracts.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/contract.validator');
const services = require('../controllers/recurring-services.controller');
const serviceRules = require('../validators/recurring-service.validator');

/**
 * /contracts — contratos con clientes.
 * Leer: contracts.read · Crear: contracts.create · Editar y cambiar estado:
 * contracts.update (cancelar exige además contracts.delete). No se borran.
 * Servicios recurrentes del contrato: GET (contracts.read) y POST
 * (contracts.update) /:id/services. MRR y ARR: GET /mrr y renovaciones: GET
 * /renewals (contracts.read). Resumen de cobros: GET /:id/summary (+ finance.read).
 */
const router = Router();
router.use(authenticate());
router.get('/', authorize('contracts.read'), validate(rules.listContractsRules), controller.list);
// MRR y ARR de hoy (antes de /:id).
router.get('/mrr', authorize('contracts.read'), services.recurringRevenue);
router.get('/renewals', authorize('contracts.read'), validate(rules.renewalsRules), controller.renewals);
router.get('/:id', authorize('contracts.read'), validate(rules.idRules), controller.show);
router.get('/:id/summary', authorize('contracts.read', 'finance.read'), validate(rules.idRules), controller.summary);
router.post('/', authorize('contracts.create'), validate(rules.createContractRules), controller.create);
router.patch('/:id', authorize('contracts.update'), validate(rules.updateContractRules), controller.update);
router.post('/:id/status', authorize('contracts.update'), validate(rules.statusRules), controller.changeStatus);
router.get('/:id/services', authorize('contracts.read'), validate(serviceRules.contractServicesRules), services.listForContract);
router.post('/:id/services', authorize('contracts.update'), validate(serviceRules.createServiceRules), services.create);

module.exports = router;
