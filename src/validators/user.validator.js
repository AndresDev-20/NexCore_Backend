'use strict';

const { body, query } = require('express-validator');
const { paginationRules, searchRule, sortRules, uuidParam } = require('./common.validator');

const fullNameRule = (chain) =>
  chain
    .isString()
    .withMessage('El nombre debe ser texto')
    .bail()
    .trim()
    .customSanitizer((value) => value.replace(/\s+/g, ' '))
    .isLength({ min: 2, max: 120 })
    .withMessage('El nombre debe tener entre 2 y 120 caracteres');

const emailRule = (chain) =>
  chain
    .customSanitizer((value) => (value === '' ? null : value))
    .if((value) => value !== null)
    .isString()
    .bail()
    .trim()
    .toLowerCase()
    .isEmail()
    .withMessage('El correo no es válido')
    .isLength({ max: 160 });

const roleIdsRule = (chain) =>
  chain
    .isArray({ min: 1, max: 10 })
    .withMessage('Asigna al menos un rol')
    .bail()
    .custom((ids) => ids.every((id) => typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id)))
    .withMessage('Uno o más roles no son identificadores válidos');

const listUsersRules = [
  ...paginationRules,
  searchRule,
  ...sortRules(['fullName', 'username', 'createdAt', 'lastLoginAt']),
  query('status').optional().isIn(['active', 'inactive']).withMessage('status debe ser active o inactive'),
  query('role').optional().isString().isLength({ max: 50 }),
];

const createUserRules = [
  fullNameRule(body('fullName')),
  body('username')
    .isString()
    .withMessage('El usuario debe ser texto')
    .bail()
    .trim()
    .toLowerCase()
    .matches(/^[a-z0-9._-]{3,50}$/)
    .withMessage('El usuario debe tener de 3 a 50 caracteres: letras sin tildes, números, punto, guion o guion bajo'),
  emailRule(body('email').optional()),
  roleIdsRule(body('roleIds')),
];

const updateUserRules = [
  uuidParam('id'),
  fullNameRule(body('fullName').optional()),
  emailRule(body('email').optional()),
  body('status').optional().isIn(['active', 'inactive']).withMessage('El estado debe ser active o inactive'),
  roleIdsRule(body('roleIds').optional()),
];

const userIdRules = [uuidParam('id')];

module.exports = { listUsersRules, createUserRules, updateUserRules, userIdRules };
