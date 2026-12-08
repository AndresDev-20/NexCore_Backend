'use strict';

const { Router } = require('express');
const controller = require('../controllers/opportunities.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/opportunity.validator');

/**
 * /opportunities — embudo comercial.
 * Leer: clients.read · Crear: clients.create · Editar y cambiar de etapa:
 * clients.update · Eliminar (nunca las ganadas): clients.delete.
 */
const router = Router();
router.use(authenticate());

router.get('/', authorize('clients.read'), validate(rules.listOpportunitiesRules), controller.list);
router.get('/pipeline', authorize('clients.read'), validate(rules.pipelineRules), controller.pipeline);
router.get('/:id', authorize('clients.read'), validate(rules.opportunityIdRules), controller.show);
router.post('/', authorize('clients.create'), validate(rules.createOpportunityRules), controller.create);
router.patch('/:id', authorize('clients.update'), validate(rules.updateOpportunityRules), controller.update);
router.post('/:id/stage', authorize('clients.update'), validate(rules.changeStageRules), controller.changeStage);
router.delete('/:id', authorize('clients.delete'), validate(rules.opportunityIdRules), controller.remove);

module.exports = router;
