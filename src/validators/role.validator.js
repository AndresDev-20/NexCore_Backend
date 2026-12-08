'use strict';

const { body } = require('express-validator');
const { uuidParam } = require('./common.validator');

const nameRule = (chain) =>
  chain
    .isString()
    .withMessage('El nombre debe ser texto')
    .bail()
    .trim()
    .customSanitizer((value) => value.replace(/\s+/g, ' '))
    .isLength({ min: 2, max: 80 })
    .withMessage('El nombre debe tener entre 2 y 80 caracteres');

const descriptionRule = body('description')
  .optional()
  .customSanitizer((value) => (value === '' ? null : value))
  .if((value) => value !== null)
  .isString()
  .bail()
  .trim()
  .isLength({ max: 255 })
  .withMessage('La descripción admite máximo 255 caracteres');

const permissionsRule = (chain) =>
  chain
    .isArray({ min: 1, max: 200 })
    .withMessage('Elige al menos un permiso')
    .bail()
    .custom((keys) => keys.every((key) => typeof key === 'string' && /^[a-z_]+\.[a-z_]+$/.test(key)))
    .withMessage('Los permisos deben tener el formato modulo.accion');

const createRoleRules = [nameRule(body('name')), descriptionRule, permissionsRule(body('permissions'))];

const updateRoleRules = [
  uuidParam('id'),
  nameRule(body('name').optional()),
  descriptionRule,
  permissionsRule(body('permissions').optional()),
];

const roleIdRules = [uuidParam('id')];

module.exports = { createRoleRules, updateRoleRules, roleIdRules };
