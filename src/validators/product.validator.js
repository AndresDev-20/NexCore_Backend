'use strict';

/**
 * Validaciones de Productos (Fase 23, tarea 23.1). El contenido del
 * manifiesto lo revisa product-manifest.service (reglas del contrato v1).
 */
const { body, query } = require('express-validator');
const { paginationRules, searchRule, uuidParam } = require('./common.validator');
const { PLAN_CODES, PRODUCT_CODE_PATTERN, PRODUCT_STATUSES } = require('../constants/products');
const { SERVICE_BILLING_CYCLES } = require('../constants/contracts');

const emptyToNull = (value) => (value === null || (typeof value === 'string' && value.trim() === '') ? null : value);
const nullable = (field) => body(field).optional().customSanitizer(emptyToNull).if((value) => value !== null);
const toText = (value) => (typeof value === 'number' ? String(value) : value);

const codeRule = (chain) =>
  chain
    .isString()
    .withMessage('El código debe ser texto')
    .bail()
    .trim()
    .toLowerCase()
    .matches(PRODUCT_CODE_PATTERN)
    .withMessage('El código va en minúsculas (letras, números, - o _), empieza por letra y tiene de 2 a 40 caracteres (p. ej. nexpos)');

const nameRule = (chain) =>
  chain
    .isString()
    .withMessage('El nombre debe ser texto')
    .bail()
    .trim()
    .customSanitizer((value) => value.replace(/\s+/g, ' '))
    .isLength({ min: 2, max: 120 })
    .withMessage('El nombre debe tener entre 2 y 120 caracteres');

const money = (chain, label) =>
  chain
    .customSanitizer(toText)
    .isString()
    .withMessage(`${label} debe ser un número`)
    .bail()
    .trim()
    .matches(/^\d{1,16}(\.\d{1,2})?$/)
    .withMessage(`${label} debe ser un número positivo con máximo 2 decimales (use punto decimal)`);

const productFields = [
  nullable('description').isString().bail().trim().isLength({ max: 1000 }).withMessage('La descripción admite máximo 1000 caracteres'),
  nullable('projectId').isUUID().withMessage('projectId no es un identificador válido'),
];

const listProductsRules = [
  ...paginationRules,
  searchRule,
  query('status').optional().isIn(PRODUCT_STATUSES).withMessage(`El estado debe ser: ${PRODUCT_STATUSES.join(', ')}`),
  query('includeRetired').optional().isBoolean().withMessage('includeRetired debe ser true o false').toBoolean(),
  query('projectId').optional().isUUID().withMessage('projectId no es un identificador válido'),
];

const createProductRules = [codeRule(body('code')), nameRule(body('name')), ...productFields];

const updateProductRules = [
  uuidParam('id'),
  codeRule(body('code').optional()),
  nameRule(body('name').optional()),
  body('status').optional().isIn(PRODUCT_STATUSES).withMessage(`El estado debe ser: ${PRODUCT_STATUSES.join(', ')}`),
  ...productFields,
];

const idRules = [uuidParam('id')];

/* ------------------------------ manifiestos ------------------------------ */

const listManifestsRules = [uuidParam('id'), ...paginationRules];
const manifestRules = [uuidParam('id'), uuidParam('manifestId')];
const uploadManifestRules = [
  uuidParam('id'),
  body('manifest')
    .custom((value) => value !== null && typeof value === 'object' && !Array.isArray(value))
    .withMessage('Envía el contenido de nexcore.manifest.json en "manifest"'),
];

/* ------------------------------ precios ------------------------------ */

const listPricesRules = [uuidParam('id'), query('includeInactive').optional().isBoolean().withMessage('includeInactive debe ser true o false').toBoolean()];

const createPriceRules = [
  uuidParam('id'),
  body('planCode').isIn(PLAN_CODES).withMessage(`El plan debe ser: ${PLAN_CODES.join(', ')}`),
  body('billingCycle').isIn(SERVICE_BILLING_CYCLES).withMessage(`La periodicidad debe ser: ${SERVICE_BILLING_CYCLES.join(', ')}`),
  body('currencyCode').isString().bail().trim().toUpperCase().matches(/^[A-Z]{3}$/).withMessage('La moneda es un código ISO de 3 letras'),
  money(body('subtotal'), 'El subtotal'),
  money(body('taxAmount').optional(), 'El IVA'),
  body('categoryId').isUUID().withMessage('Elige la categoría de ingreso'),
  nullable('notes').isString().bail().trim().isLength({ max: 500 }).withMessage('Las notas admiten máximo 500 caracteres'),
];

const updatePriceRules = [
  uuidParam('id'),
  uuidParam('priceId'),
  money(body('subtotal').optional(), 'El subtotal'),
  money(body('taxAmount').optional(), 'El IVA'),
  body('categoryId').optional().isUUID().withMessage('categoryId no es un identificador válido'),
  body('isActive').optional().isBoolean({ strict: true }).withMessage('isActive debe ser true o false'),
  nullable('notes').isString().bail().trim().isLength({ max: 500 }).withMessage('Las notas admiten máximo 500 caracteres'),
];

module.exports = {
  listProductsRules,
  createProductRules,
  updateProductRules,
  idRules,
  listManifestsRules,
  manifestRules,
  uploadManifestRules,
  listPricesRules,
  createPriceRules,
  updatePriceRules,
};
