'use strict';

const { Router } = require('express');
const controller = require('../controllers/calendar.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/calendar.validator');

/**
 * /calendar — vista unificada y eventos propios. Todo exige calendar.read;
 * cada fuente de la vista exige además el permiso de su módulo, y un evento
 * solo lo edita o cancela quien lo creó (o el superadministrador).
 */
const router = Router();
router.use(authenticate(), authorize('calendar.read'));
router.get('/', validate(rules.feedRules), controller.feed);
router.post('/events', validate(rules.createEventRules), controller.createEvent);
router.get('/events/:id', validate(rules.idRules), controller.showEvent);
router.patch('/events/:id', validate(rules.updateEventRules), controller.updateEvent);
router.post('/events/:id/cancel', validate(rules.idRules), controller.cancelEvent);

module.exports = router;
