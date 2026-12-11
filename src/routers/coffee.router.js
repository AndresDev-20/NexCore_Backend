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
 *   coffee.invest: registrar, corregir y anular inversiones y gastos, y pagar
 *                  a los recolectores (planillas, Fase 35).
 *   coffee.harvest: recolectores, precio del kilo y pesajes (Fase 35).
 *   coffee.sell:   bodega de café seco y ventas (Fase 35).
 * Ningún rol base trae estos permisos; el superadministrador siempre.
 */
const router = Router();
router.use(authenticate());

const read = authorize('coffee.read');
const manage = authorize('coffee.read', 'coffee.manage');
const invest = authorize('coffee.read', 'coffee.invest');
const harvest = authorize('coffee.read', 'coffee.harvest');
const sell = authorize('coffee.read', 'coffee.sell');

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

// Fase 35: cosecha (lectura con coffee.read; escribir con coffee.harvest).
router.get('/pickers', read, validate(rules.pickerListRules), controller.listPickers);
router.get('/pickers/:id', read, validate(rules.idRules), controller.showPicker);
router.post('/pickers', harvest, validate(rules.pickerCreateRules), controller.createPicker);
router.patch('/pickers/:id', harvest, validate(rules.pickerUpdateRules), controller.updatePicker);
router.delete('/pickers/:id', harvest, validate(rules.idRules), controller.removePicker);

router.get('/picking-prices', read, controller.listPrices);
router.post('/picking-prices', harvest, validate(rules.priceCreateRules), controller.createPrice);
router.delete('/picking-prices/:id', harvest, validate(rules.idRules), controller.removePrice);

router.get('/weighings', read, validate(rules.weighingListRules), controller.listWeighings);
router.post('/weighings', harvest, validate(rules.weighingCreateRules), controller.createWeighing);
router.patch('/weighings/:id', harvest, validate(rules.weighingUpdateRules), controller.updateWeighing);
router.delete('/weighings/:id', harvest, validate(rules.idRules), controller.removeWeighing);
router.get('/harvest/week', read, validate(rules.weekRules), controller.week);

// Planillas: mueven plata (coffee.invest).
router.get('/payrolls', read, validate(rules.payrollListRules), controller.listPayrolls);
router.get('/payrolls/:id', read, validate(rules.idRules), controller.showPayroll);
router.post('/payrolls', invest, validate(rules.payrollCreateRules), controller.createPayroll);
router.patch('/payrolls/:id', invest, validate(rules.payrollUpdateRules), controller.updatePayroll);
router.post('/payrolls/:id/void', invest, validate(rules.voidRules), controller.voidPayroll);

// Bodega y ventas (coffee.sell para escribir).
router.get('/stock', read, controller.stock);
router.get('/dry-batches', read, validate(rules.batchListRules), controller.listBatches);
router.post('/dry-batches', sell, validate(rules.batchCreateRules), controller.createBatch);
router.patch('/dry-batches/:id', sell, validate(rules.batchUpdateRules), controller.updateBatch);
router.delete('/dry-batches/:id', sell, validate(rules.idRules), controller.removeBatch);
router.get('/sales', read, validate(rules.saleListRules), controller.listSales);
router.get('/sales/:id', read, validate(rules.idRules), controller.showSale);
router.post('/sales', sell, validate(rules.saleCreateRules), controller.createSale);
router.patch('/sales/:id', sell, validate(rules.saleUpdateRules), controller.updateSale);
router.post('/sales/:id/void', sell, validate(rules.voidRules), controller.voidSale);

module.exports = router;
