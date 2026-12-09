'use strict';

const { body, query } = require('express-validator');
const { uuidParam } = require('./common.validator');
const { CATEGORY_TYPES, PAYMENT_METHOD_TYPES } = require('../constants/catalogs');

const nameRule = (chain, max) =>
  chain
    .isString()
    .withMessage('El nombre debe ser texto')
    .bail()
    .trim()
    .customSanitizer((value) => value.replace(/\s+/g, ' '))
    .isLength({ min: 2, max })
    .withMessage(`El nombre debe tener entre 2 y ${max} caracteres`);

const descriptionRule = body('description')
  .optional()
  .customSanitizer((value) => (value === '' ? null : value))
  .if((value) => value !== null)
  .isString()
  .bail()
  .trim()
  .isLength({ max: 255 })
  .withMessage('La descripción admite máximo 255 caracteres');

const sortOrderRule = body('sortOrder')
  .optional()
  .isInt({ min: 0, max: 9999 })
  .withMessage('El orden debe ser un entero entre 0 y 9999')
  .toInt();

const isActiveRule = body('isActive')
  .optional()
  .isBoolean({ strict: true })
  .withMessage('isActive debe ser true o false');

const includeInactiveRule = query('includeInactive')
  .optional()
  .isBoolean()
  .withMessage('includeInactive debe ser true o false')
  .toBoolean();

/* ---------- Categorías ---------- */

const listCategoriesRules = [
  query('type').optional().isIn(CATEGORY_TYPES).withMessage('type debe ser income, expense o personal'),
  includeInactiveRule,
];

const createCategoryRules = [
  nameRule(body('name'), 80),
  body('type').optional().isIn(CATEGORY_TYPES).withMessage('El tipo debe ser income (ingreso), expense (gasto del negocio) o personal (gasto personal)'),
  body('parentId').optional({ values: 'null' }).isUUID().withMessage('parentId no es un identificador válido'),
  descriptionRule,
  sortOrderRule,
];

const updateCategoryRules = [
  uuidParam('id'),
  nameRule(body('name').optional(), 80),
  descriptionRule,
  sortOrderRule,
  isActiveRule,
];

/* ---------- Métodos de pago ---------- */

const listPaymentMethodsRules = [includeInactiveRule];

const typeRule = (chain) =>
  chain.isIn(PAYMENT_METHOD_TYPES).withMessage(`El tipo debe ser uno de: ${PAYMENT_METHOD_TYPES.join(', ')}`);

const createPaymentMethodRules = [
  nameRule(body('name'), 60),
  typeRule(body('type')),
  descriptionRule,
  sortOrderRule,
];

const updatePaymentMethodRules = [
  uuidParam('id'),
  nameRule(body('name').optional(), 60),
  typeRule(body('type').optional()),
  descriptionRule,
  sortOrderRule,
  isActiveRule,
];

module.exports = {
  listCategoriesRules,
  createCategoryRules,
  updateCategoryRules,
  listPaymentMethodsRules,
  createPaymentMethodRules,
  updatePaymentMethodRules,
};
