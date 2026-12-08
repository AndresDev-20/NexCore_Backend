'use strict';

const { Router } = require('express');
const controller = require('../controllers/currencies.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/currency.validator');

const read = authorize('settings.read');
const manage = authorize('settings.manage');

/** /currencies */
const currenciesRouter = Router();
currenciesRouter.use(authenticate());
currenciesRouter.get('/', read, controller.list);
currenciesRouter.get('/catalog', read, controller.catalog);
currenciesRouter.patch('/:code', manage, validate(rules.setCurrencyRules), controller.setActive);

/** /exchange-rates */
const exchangeRatesRouter = Router();
exchangeRatesRouter.use(authenticate());
exchangeRatesRouter.get('/', read, validate(rules.listRatesRules), controller.listRates);
exchangeRatesRouter.get('/effective', read, validate(rules.effectiveRateRules), controller.effectiveRate);
exchangeRatesRouter.post('/', manage, validate(rules.createRateRules), controller.createRate);
exchangeRatesRouter.patch('/:id', manage, validate(rules.updateRateRules), controller.updateRate);

module.exports = { currenciesRouter, exchangeRatesRouter };
