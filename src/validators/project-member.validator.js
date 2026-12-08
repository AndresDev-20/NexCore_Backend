'use strict';

const { body, query } = require('express-validator');
const { uuidParam } = require('./common.validator');

const emptyToNull = (value) =>
  value === null || (typeof value === 'string' && value.trim() === '') ? null : value;

const roleRule = body('role')
  .optional()
  .customSanitizer(emptyToNull)
  .if((value) => value !== null)
  .isString()
  .withMessage('El rol debe ser texto')
  .bail()
  .trim()
  .customSanitizer((value) => value.replace(/\s+/g, ' '))
  .isLength({ min: 2, max: 80 })
  .withMessage('El rol en el proyecto debe tener entre 2 y 80 caracteres');

const dateRule = (chain, label) =>
  chain
    .isISO8601({ strict: true })
    .withMessage(`${label} debe tener el formato AAAA-MM-DD`)
    .bail()
    .customSanitizer((value) => String(value).slice(0, 10));

const listMembersRules = [
  uuidParam('id'),
  query('includeFormer').optional().isBoolean().withMessage('includeFormer debe ser true o false').toBoolean(),
];

const addMemberRules = [
  uuidParam('id'),
  body('employeeId').isUUID().withMessage('Elige el colaborador'),
  roleRule,
  dateRule(body('joinedAt').optional(), 'La fecha de entrada'),
];

const updateMemberRules = [uuidParam('id'), roleRule, dateRule(body('joinedAt').optional(), 'La fecha de entrada')];

const removeMemberRules = [uuidParam('id'), dateRule(query('leftAt').optional(), 'La fecha de salida')];

module.exports = { listMembersRules, addMemberRules, updateMemberRules, removeMemberRules };
