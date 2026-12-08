'use strict';

const { Router } = require('express');
const controller = require('../controllers/payments.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/payment.validator');

/**
 * /payments — recibos (entradas) y egresos (salidas).
 * Leer: finance.read · Crear borrador: finance.create ·
 * Editar/eliminar borrador: finance.update ·
 * Confirmar y aplicar saldo a favor: finance.approve · Anular: finance.void.
 */
const router = Router();
router.use(authenticate());
router.get('/', authorize('finance.read'), validate(rules.listPaymentsRules), controller.list);
router.get('/:id', authorize('finance.read'), validate(rules.idRules), controller.show);
router.post('/', authorize('finance.create'), validate(rules.createPaymentRules), controller.create);
router.patch('/:id', authorize('finance.update'), validate(rules.updatePaymentRules), controller.update);
router.delete('/:id', authorize('finance.update'), validate(rules.idRules), controller.remove);
router.post('/:id/confirm', authorize('finance.approve'), validate(rules.confirmPaymentRules), controller.confirm);
router.post('/:id/allocations', authorize('finance.approve'), validate(rules.allocatePaymentRules), controller.allocate);
router.post('/:id/void', authorize('finance.void'), validate(rules.voidPaymentRules), controller.voidOne);

/**
 * POST /payables/paid — "gasto ya pagado": crea la cuenta por pagar emitida y
 * su egreso confirmado en un solo paso. Exige crear y confirmar.
 */
const paidExpenseRouter = Router();
paidExpenseRouter.use(authenticate());
paidExpenseRouter.post('/', authorize('finance.create', 'finance.approve'), validate(rules.paidExpenseRules), controller.recordPaidExpense);

module.exports = { paymentsRouter: router, paidExpenseRouter };
