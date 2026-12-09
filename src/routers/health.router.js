'use strict';

const { Router } = require('express');
const healthController = require('../controllers/health.controller');

const router = Router();

router.get('/', healthController.getHealth);
// Fase 30: vivo (sin base de datos) y listo (base de datos y migraciones al día).
router.get('/live', healthController.getLive);
router.get('/ready', healthController.getReady);

module.exports = router;
