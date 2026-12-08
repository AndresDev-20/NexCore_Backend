'use strict';

const { Router } = require('express');
const controller = require('../controllers/finance-operations.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/account-transfer.validator');

/**
 * /account-transfers — traslados entre cuentas propias.
 * Leer: finance.read · Registrar (mueve dinero, sin borrador): finance.approve · Anular: finance.void.
 */
const transfersRouter = Router();
transfersRouter.use(authenticate());
transfersRouter.get('/', authorize('finance.read'), validate(rules.listTransfersRules), controller.listTransfers);
transfersRouter.get('/:id', authorize('finance.read'), validate(rules.idRules), controller.showTransfer);
transfersRouter.post('/', authorize('finance.approve'), validate(rules.createTransferRules), controller.createTransfer);
transfersRouter.post('/:id/void', authorize('finance.void'), validate(rules.voidTransferRules), controller.voidTransfer);

/** /finance — resumen del período y resúmenes por cliente y proyecto (finance.read). */
const financeRouter = Router();
financeRouter.use(authenticate());
financeRouter.get('/summary', authorize('finance.read'), validate(rules.periodRules), controller.summary);
/** Resumen financiero de un cliente (ficha del cliente) y rentabilidad de un proyecto (ficha del proyecto). */
financeRouter.get('/clients/:id/summary', authorize('finance.read'), validate(rules.idRules), controller.clientSummary);
financeRouter.get('/projects/:id/summary', authorize('finance.read'), validate(rules.idRules), controller.projectSummary);

module.exports = { transfersRouter, financeRouter };
