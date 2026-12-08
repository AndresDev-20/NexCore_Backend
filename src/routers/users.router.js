'use strict';

const { Router } = require('express');
const controller = require('../controllers/users.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/user.validator');

/** /users — gestión de usuarios de la empresa. */
const router = Router();
router.use(authenticate());

router.get('/', authorize('users.read'), validate(rules.listUsersRules), controller.list);
router.get('/:id', authorize('users.read'), validate(rules.userIdRules), controller.show);
router.post('/', authorize('users.create'), validate(rules.createUserRules), controller.create);
router.patch('/:id', authorize('users.update'), validate(rules.updateUserRules), controller.update);
router.post(
  '/:id/reset-password',
  authorize('users.update'),
  validate(rules.userIdRules),
  controller.resetPassword
);

module.exports = router;
