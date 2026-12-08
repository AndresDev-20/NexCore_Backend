'use strict';

const { Router } = require('express');
const controller = require('../controllers/report.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize, authorizeAny } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/report.validator');

/**
 * /reports — reportes (Fase 27). Basta con reports.read o reports.financial
 * para entrar; cada reporte exige además su propio permiso (lo revisa el
 * servicio) y la lista solo incluye los que el usuario puede abrir.
 */
const router = Router();
router.use(authenticate());
router.get('/', authorizeAny('reports.read', 'reports.financial'), controller.list);
router.get('/:key', authorizeAny('reports.read', 'reports.financial'), validate(rules.runRules), controller.run);
// Descargar exige reports.export además del permiso del reporte (lo revisa el servicio).
router.get('/:key/export', authorize('reports.export'), validate(rules.exportRules), controller.exportOne);

module.exports = router;
