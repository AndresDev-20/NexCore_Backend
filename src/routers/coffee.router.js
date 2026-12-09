'use strict';

const { Router } = require('express');
const controller = require('../controllers/coffee.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/coffee.validator');

/**
 * /coffee — NexCoffe, el cultivo de café del dueño (Fase 34).
 *   coffee.read:   panel, listas, lotes, inversiones y plan de labores.
 *   coffee.manage: crear y modificar lotes y el plan de labores.
 *   coffee.invest: registrar, corregir y anular inversiones.
 * Ningún rol base trae estos permisos; el superadministrador siempre.
 */
const router = Router();
router.use(authenticate());

const read = authorize('coffee.read');
const manage = authorize('coffee.read', 'coffee.manage');
const invest = authorize('coffee.read', 'coffee.invest');

router.get('/panel', read, controller.panel);
router.get('/lookups', read, controller.lookups);

router.get('/lots', read, validate(rules.lotListRules), controller.listLots);
router.get('/lots/:id', read, validate(rules.idRules), controller.showLot);
router.post('/lots', manage, validate(rules.lotCreateRules), controller.createLot);
router.patch('/lots/:id', manage, validate(rules.lotUpdateRules), controller.updateLot);
router.delete('/lots/:id', manage, validate(rules.idRules), controller.removeLot);

router.get('/investments', read, validate(rules.investmentListRules), controller.listInvestments);
router.get('/investments/:id', read, validate(rules.idRules), controller.showInvestment);
router.post('/investments', invest, validate(rules.investmentCreateRules), controller.createInvestment);
router.patch('/investments/:id', invest, validate(rules.investmentUpdateRules), controller.updateInvestment);
router.post('/investments/:id/void', invest, validate(rules.voidRules), controller.voidInvestment);

router.get('/care-plans', read, validate(rules.planListRules), controller.listPlans);
router.post('/care-plans', manage, validate(rules.planCreateRules), controller.createPlan);
router.patch('/care-plans/:id', manage, validate(rules.planUpdateRules), controller.updatePlan);
router.delete('/care-plans/:id', manage, validate(rules.idRules), controller.removePlan);

module.exports = router;
