'use strict';

const { Router } = require('express');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const { documentController } = require('../controllers/finance-documents.controller');
const receivableService = require('../services/receivable.service');
const payableService = require('../services/payable.service');
const receivableRules = require('../validators/receivable.validator');
const payableRules = require('../validators/payable.validator');

/**
 * /receivables (cuentas por cobrar) y /payables (cuentas por pagar), mismos permisos:
 * Leer: finance.read · Crear borrador: finance.create ·
 * Editar/eliminar borrador (y corregir notas o n.º de factura): finance.update ·
 * Emitir: finance.approve · Anular: finance.void.
 */
function documentRouter(service, rules) {
  const controller = documentController(service);
  const router = Router();
  router.use(authenticate());
  router.get('/', authorize('finance.read'), validate(rules.listRules), controller.list);
  router.get('/:id', authorize('finance.read'), validate(rules.idRules), controller.show);
  router.post('/', authorize('finance.create'), validate(rules.createRules), controller.create);
  router.patch('/:id', authorize('finance.update'), validate(rules.updateRules), controller.update);
  router.delete('/:id', authorize('finance.update'), validate(rules.idRules), controller.remove);
  router.post('/:id/issue', authorize('finance.approve'), validate(rules.issueRules), controller.issue);
  router.post('/:id/void', authorize('finance.void'), validate(rules.voidRules), controller.voidOne);
  return router;
}

module.exports = {
  receivablesRouter: documentRouter(receivableService, receivableRules),
  payablesRouter: documentRouter(payableService, payableRules),
};
