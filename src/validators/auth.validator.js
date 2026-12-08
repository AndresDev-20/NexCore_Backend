'use strict';

const { body } = require('express-validator');

/** Política de contraseñas de NexCore. */
const PASSWORD_POLICY = Object.freeze({
  minLength: 8,
  // bcrypt solo usa los primeros 72 bytes; más allá se ignorarían en silencio.
  maxBytes: 72,
});

const loginRules = [
  body('identifier')
    .isString()
    .withMessage('Ingresa tu usuario o correo')
    .bail()
    .trim()
    .notEmpty()
    .withMessage('Ingresa tu usuario o correo')
    .isLength({ max: 160 })
    .withMessage('El usuario o correo es demasiado largo'),
  body('password')
    .isString()
    .withMessage('Ingresa tu contraseña')
    .bail()
    .notEmpty()
    .withMessage('Ingresa tu contraseña')
    .isLength({ max: 200 })
    .withMessage('La contraseña es demasiado larga'),
];

const changePasswordRules = [
  body('currentPassword')
    .isString()
    .withMessage('Ingresa tu contraseña actual')
    .bail()
    .notEmpty()
    .withMessage('Ingresa tu contraseña actual'),
  body('newPassword')
    .isString()
    .withMessage('Ingresa la nueva contraseña')
    .bail()
    .isLength({ min: PASSWORD_POLICY.minLength })
    .withMessage(`La nueva contraseña debe tener al menos ${PASSWORD_POLICY.minLength} caracteres`)
    .bail()
    .custom((value) => Buffer.byteLength(value, 'utf8') <= PASSWORD_POLICY.maxBytes)
    .withMessage('La nueva contraseña es demasiado larga (máximo 72 bytes)')
    .bail()
    .matches(/[A-Za-zÁÉÍÓÚáéíóúÑñ]/)
    .withMessage('La nueva contraseña debe incluir al menos una letra')
    .bail()
    .matches(/\d/)
    .withMessage('La nueva contraseña debe incluir al menos un número'),
];

module.exports = { loginRules, changePasswordRules, PASSWORD_POLICY };
