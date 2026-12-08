'use strict';

const { Router } = require('express');
const authController = require('../controllers/auth.controller');
const authenticate = require('../middlewares/authenticate');
const validate = require('../middlewares/validate');
const { loginLimiter } = require('../middlewares/rateLimit');
const { loginRules, changePasswordRules } = require('../validators/auth.validator');

const router = Router();

// Las respuestas de autenticación nunca se guardan en caché (contienen tokens).
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

router.post('/login', loginLimiter, validate(loginRules), authController.login);
router.post('/refresh', authController.refresh);
router.post('/logout', authController.logout);

// Permitidas aunque el usuario deba cambiar su contraseña.
router.get('/me', authenticate({ allowPendingPasswordChange: true }), authController.me);
router.post(
  '/change-password',
  loginLimiter,
  authenticate({ allowPendingPasswordChange: true }),
  validate(changePasswordRules),
  authController.changePassword
);

module.exports = router;
