'use strict';

const { Router } = require('express');
const controller = require('../controllers/finance-catalogs.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/finance-catalog.validator');
const operations = require('../controllers/finance-operations.controller');
const operationRules = require('../validators/account-transfer.validator');

/**
 * /vendors — proveedores. Leer: finance.read · Crear: finance.create ·
 * Editar: finance.update · Archivar/desarchivar: finance.update (no se borran).
 */
const vendorsRouter = Router();
vendorsRouter.use(authenticate());
vendorsRouter.get('/', authorize('finance.read'), validate(rules.listVendorsRules), controller.listVendors);
vendorsRouter.get('/:id', authorize('finance.read'), validate(rules.idRules), controller.showVendor);
vendorsRouter.post('/', authorize('finance.create'), validate(rules.createVendorRules), controller.createVendor);
vendorsRouter.patch('/:id', authorize('finance.update'), validate(rules.updateVendorRules), controller.updateVendor);
vendorsRouter.post('/:id/archive', authorize('finance.update'), validate(rules.idRules), controller.archiveVendor);
vendorsRouter.post('/:id/unarchive', authorize('finance.update'), validate(rules.idRules), controller.unarchiveVendor);

/**
 * /financial-accounts — bancos, caja y billeteras. Leer: finance.read ·
 * Crear y editar: finance.approve (definen dónde está el dinero y su saldo
 * inicial: no las maneja cualquiera que registre movimientos).
 */
const accountsRouter = Router();
accountsRouter.use(authenticate());
accountsRouter.get('/', authorize('finance.read'), validate(rules.listAccountsRules), controller.listAccounts);
// Saldos y libro de cada cuenta (13.5); /balances va antes de /:id.
accountsRouter.get('/balances', authorize('finance.read'), validate(operationRules.balancesRules), operations.balances);
accountsRouter.get('/:id', authorize('finance.read'), validate(rules.idRules), controller.showAccount);
accountsRouter.get('/:id/movements', authorize('finance.read'), validate(operationRules.movementsRules), operations.movements);
accountsRouter.post('/', authorize('finance.approve'), validate(rules.createAccountRules), controller.createAccount);
accountsRouter.patch('/:id', authorize('finance.approve'), validate(rules.updateAccountRules), controller.updateAccount);

module.exports = { vendorsRouter, accountsRouter };
