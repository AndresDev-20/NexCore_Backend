'use strict';

const { Router } = require('express');
const controller = require('../controllers/project-sales.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/project-sale.validator');

/**
 * /project-sales — ventas de proyectos (Fase 32). Ver: projects.financial
 * (precios). Registrar, editar, entregar, programar cuotas y cancelar:
 * projects.sell. Crear el contrato de mensualidad exige además
 * contracts.create; cancelar con cuotas pendientes, finance.void (los valida
 * el servicio con los permisos que le pasa el controlador).
 */
const router = Router();
router.use(authenticate());
router.get('/', authorize('projects.financial'), validate(rules.listRules), controller.list);
router.get('/:id', authorize('projects.financial'), validate(rules.idRules), controller.show);
router.post('/', authorize('projects.sell'), validate(rules.createRules), controller.create);
router.patch('/:id', authorize('projects.sell'), validate(rules.updateRules), controller.update);
router.post('/:id/deliver', authorize('projects.sell'), validate(rules.deliverRules), controller.deliver);
router.post('/:id/installments', authorize('projects.sell'), validate(rules.installmentsRules), controller.addInstallments);
router.post('/:id/cancel', authorize('projects.sell'), validate(rules.cancelRules), controller.cancel);

module.exports = router;
