'use strict';

const { Router } = require('express');
const controller = require('../controllers/time-entries.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/time-entry.validator');

/**
 * /time-entries — horas de los proyectos que el usuario puede ver.
 * Leer y totales: tasks.read · Registrar, editar y eliminar: tasks.update
 * (las propias; las de otros, el responsable del proyecto o projects.update).
 */
const router = Router();
router.use(authenticate());
router.get('/', authorize('tasks.read'), validate(rules.listRules), controller.list);
router.get('/summary', authorize('tasks.read'), validate(rules.summaryRules), controller.summary);
router.get('/:id', authorize('tasks.read'), validate(rules.idRules), controller.show);
router.post('/', authorize('tasks.update'), validate(rules.createRules), controller.create);
router.patch('/:id', authorize('tasks.update'), validate(rules.updateRules), controller.update);
router.delete('/:id', authorize('tasks.update'), validate(rules.idRules), controller.remove);

module.exports = router;
