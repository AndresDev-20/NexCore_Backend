'use strict';

const { Router } = require('express');
const rolesController = require('../controllers/roles.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/role.validator');

/** /roles — consultar requiere roles.read; crear, editar y eliminar, roles.manage. */
const rolesRouter = Router();
rolesRouter.use(authenticate());
rolesRouter.get('/', authorize('roles.read'), rolesController.list);
rolesRouter.get('/:id', authorize('roles.read'), validate(rules.roleIdRules), rolesController.show);
rolesRouter.post('/', authorize('roles.manage'), validate(rules.createRoleRules), rolesController.create);
rolesRouter.patch('/:id', authorize('roles.manage'), validate(rules.updateRoleRules), rolesController.update);
rolesRouter.delete('/:id', authorize('roles.manage'), validate(rules.roleIdRules), rolesController.remove);

const permissionsRouter = Router();
permissionsRouter.use(authenticate(), authorize('roles.read'));
permissionsRouter.get('/', rolesController.permissions);

module.exports = { rolesRouter, permissionsRouter };
