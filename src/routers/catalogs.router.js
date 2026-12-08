'use strict';

const { Router } = require('express');
const controller = require('../controllers/catalogs.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/catalog.validator');

const read = authorize('settings.read');
const manage = authorize('settings.manage');

/** /categories */
const categoriesRouter = Router();
categoriesRouter.use(authenticate());
categoriesRouter.get('/', read, validate(rules.listCategoriesRules), controller.listCategories);
categoriesRouter.post('/', manage, validate(rules.createCategoryRules), controller.createCategory);
categoriesRouter.patch('/:id', manage, validate(rules.updateCategoryRules), controller.updateCategory);

/** /payment-methods */
const paymentMethodsRouter = Router();
paymentMethodsRouter.use(authenticate());
paymentMethodsRouter.get('/', read, validate(rules.listPaymentMethodsRules), controller.listPaymentMethods);
paymentMethodsRouter.post('/', manage, validate(rules.createPaymentMethodRules), controller.createPaymentMethod);
paymentMethodsRouter.patch('/:id', manage, validate(rules.updatePaymentMethodRules), controller.updatePaymentMethod);

module.exports = { categoriesRouter, paymentMethodsRouter };
