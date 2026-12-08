'use strict';

const { Router } = require('express');
const controller = require('../controllers/dashboard.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/dashboard.validator');

/**
 * /dashboard — indicadores de la empresa (dashboard.read). Cada sección exige
 * además el permiso de su módulo; sin él no viene en la respuesta.
 */
const router = Router();
router.use(authenticate());
router.get('/', authorize('dashboard.read'), controller.overview);
router.get('/trends', authorize('dashboard.read'), validate(rules.trendsRules), controller.trends);

module.exports = router;
