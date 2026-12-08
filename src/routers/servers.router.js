'use strict';

const { Router } = require('express');
const controller = require('../controllers/servers.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/server.validator');

/**
 * /servers — servidores de Nexoon.
 * Leer: infrastructure.read (los precios solo con infrastructure.financial) ·
 * Crear y editar (incluye cancelar y repartir): infrastructure.manage. No se borran.
 */
const router = Router();
router.use(authenticate());
router.get('/', authorize('infrastructure.read'), validate(rules.listServersRules), controller.list);
router.get('/:id', authorize('infrastructure.read'), validate(rules.idRules), controller.show);
router.post('/', authorize('infrastructure.manage'), validate(rules.createServerRules), controller.create);
router.patch('/:id', authorize('infrastructure.manage'), validate(rules.updateServerRules), controller.update);
router.get('/:id/allocations', authorize('infrastructure.read'), validate(rules.idRules), controller.allocations);
router.put('/:id/allocations', authorize('infrastructure.manage'), validate(rules.allocationRules), controller.setAllocations);

module.exports = router;
