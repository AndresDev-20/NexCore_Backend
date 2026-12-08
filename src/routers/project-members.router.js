'use strict';

const { Router } = require('express');
const controller = require('../controllers/project-members.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/project-member.validator');

/**
 * /project-members/:id — editar o retirar a un miembro del proyecto.
 * (Listar y agregar van anidados en /projects/:id/members.)
 * DELETE no borra: guarda la fecha de salida.
 */
const router = Router();
router.use(authenticate());

router.patch('/:id', authorize('projects.update'), validate(rules.updateMemberRules), controller.update);
router.delete('/:id', authorize('projects.update'), validate(rules.removeMemberRules), controller.remove);

module.exports = router;
