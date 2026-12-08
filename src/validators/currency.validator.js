'use strict';

const { body, param, query } = require('express-validator');
const { paginationRules, uuidParam } = require('./common.validator');

const currencyCodeRule = (chain) =>
  chain
    .isString()
    .withMessage('El código de moneda debe ser texto')
    .bail()
    .trim()
    .toUpperCase()
    .matches(/^[A-Z]{3}$/)
    .withMessage('El código de moneda tiene 3 letras (ISO 4217, p. ej. USD)');

/**
 * Tasa: número positivo con hasta 12 enteros y 6 decimales.
 * Se convierte a texto para no perder precisión (nunca a número de JS).
 */
const rateRule = (chain) =>
  chain
    .customSanitizer((value) => (typeof value === 'number' ? String(value) : value))
    .isString()
    .withMessage('La tasa debe ser un número')
    .bail()
    .trim()
    .matches(/^\d{1,12}(\.\d{1,6})?$/)
    .withMessage('La tasa debe ser un número positivo con máximo 6 decimales (use punto decimal)')
    .bail()
    .custom((value) => /[1-9]/.test(value))
    .withMessage('La tasa debe ser mayor que cero');

const notesRule = body('notes')
  .optional()
  .customSanitizer((value) => (value === '' ? null : value))
  .if((value) => value !== null)
  .isString()
  .bail()
  .trim()
  .isLength({ max: 255 })
  .withMessage('La nota admite máximo 255 caracteres');

const setCurrencyRules = [
  currencyCodeRule(param('code')),
  body('isActive').isBoolean({ strict: true }).withMessage('isActive debe ser true o false'),
];

const listRatesRules = [
  ...paginationRules,
  currencyCodeRule(query('currency').optional()),
  query('from').optional().isISO8601({ strict: true }).withMessage('from debe ser una fecha (AAAA-MM-DD)'),
  query('to').optional().isISO8601({ strict: true }).withMessage('to debe ser una fecha (AAAA-MM-DD)'),
];

const createRateRules = [
  currencyCodeRule(body('currencyCode')),
  rateRule(body('rate')),
  body('effectiveDate')
    .isISO8601({ strict: true })
    .withMessage('La fecha de vigencia debe tener el formato AAAA-MM-DD')
    .bail()
    .customSanitizer((value) => String(value).slice(0, 10)),
  notesRule,
];

const updateRateRules = [uuidParam('id'), rateRule(body('rate').optional()), notesRule];

const effectiveRateRules = [
  currencyCodeRule(query('currency')),
  query('date')
    .optional()
    .isISO8601({ strict: true })
    .withMessage('date debe ser una fecha (AAAA-MM-DD)')
    .bail()
    .customSanitizer((value) => String(value).slice(0, 10)),
];

module.exports = {
  setCurrencyRules,
  listRatesRules,
  createRateRules,
  updateRateRules,
  effectiveRateRules,
};
