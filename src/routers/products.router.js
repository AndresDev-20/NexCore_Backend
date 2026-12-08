'use strict';

const { Router } = require('express');
const controller = require('../controllers/products.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/product.validator');

/**
 * /products — catálogo de productos de Nexoon (Fase 23).
 * Leer (productos, manifiestos y precios): products.read.
 * Crear y editar productos, subir manifiestos y gestionar precios: products.manage.
 * Nada se borra: los productos se retiran y los precios se desactivan.
 */
const router = Router();
router.use(authenticate());
router.get('/', authorize('products.read'), validate(rules.listProductsRules), controller.list);
router.get('/:id', authorize('products.read'), validate(rules.idRules), controller.show);
router.post('/', authorize('products.manage'), validate(rules.createProductRules), controller.create);
router.patch('/:id', authorize('products.manage'), validate(rules.updateProductRules), controller.update);

router.get('/:id/manifests', authorize('products.read'), validate(rules.listManifestsRules), controller.listManifests);
router.get('/:id/manifests/:manifestId', authorize('products.read'), validate(rules.manifestRules), controller.showManifest);
router.post('/:id/manifests', authorize('products.manage'), validate(rules.uploadManifestRules), controller.uploadManifest);

router.get('/:id/prices', authorize('products.read'), validate(rules.listPricesRules), controller.listPrices);
router.post('/:id/prices', authorize('products.manage'), validate(rules.createPriceRules), controller.createPrice);
router.patch('/:id/prices/:priceId', authorize('products.manage'), validate(rules.updatePriceRules), controller.updatePrice);

module.exports = router;
