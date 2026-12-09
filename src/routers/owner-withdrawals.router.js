'use strict';

const { Router } = require('express');
const controller = require('../controllers/owner-withdrawals.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/owner-withdrawal.validator');

/**
 * /owner-withdrawals — gastos personales del dueño (Fase 31). Todo con
 * finance.personal: el detalle de en qué se gastó es privado. Quien solo tiene
 * finance.read ve el total como «Retiro del dueño» en saldos y resúmenes.
 */
const router = Router();
router.use(authenticate());
router.get('/', authorize('finance.personal'), validate(rules.listRules), controller.list);
router.get('/:id', authorize('finance.personal'), validate(rules.idRules), controller.show);
router.post('/', authorize('finance.personal'), validate(rules.createRules), controller.create);
router.post('/:id/void', authorize('finance.personal'), validate(rules.voidRules), controller.voidOne);

module.exports = router;
