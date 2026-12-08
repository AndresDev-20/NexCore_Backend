'use strict';

/** Validaciones de servicios recurrentes (Fase 17, tarea 17.2). */
const { body, query } = require('express-validator');
const { paginationRules, uuidParam } = require('./common.validator');
const { RECURRING_SERVICE_STATUSES, SERVICE_BILLING_CYCLES } = require('../constants/contracts');

const emptyToNull = (value) => (value === null || (typeof value === 'string' && value.trim() === '') ? null : value);
const nullable = (field) => body(field).optional().customSanitizer(emptyToNull).if((value) => value !== null);
const toText = (value) => (typeof value === 'number' ? String(value) : value);

const money = (chain, label) =>
  chain
    .customSanitizer(toText)
    .isString()
    .withMessage(`${label} debe ser un número`)
    .bail()
    .trim()
    .matches(/^\d{1,16}(\.\d{1,2})?$/)
    .withMessage(`${label} debe ser un número positivo con máximo 2 decimales (use punto decimal)`);

const dateRule = (chain, label) =>
  chain.isISO8601({ strict: true }).withMessage(`${label} debe tener el formato AAAA-MM-DD`).bail().customSanitizer((v) => String(v).slice(0, 10));

const nameRule = (chain) =>
  chain
    .isString()
    .withMessage('El nombre debe ser texto')
    .bail()
    .trim()
    .customSanitizer((value) => value.replace(/\s+/g, ' '))
    .isLength({ min: 3, max: 150 })
    .withMessage('El nombre debe tener entre 3 y 150 caracteres');

const cycleRule = (chain) => chain.isIn(SERVICE_BILLING_CYCLES).withMessage(`La periodicidad debe ser: ${SERVICE_BILLING_CYCLES.join(', ')}`);

const common = [
  nullable('description').isString().bail().trim().isLength({ max: 500 }).withMessage('La descripción admite máximo 500 caracteres'),
  money(body('taxAmount').optional(), 'El IVA'),
  body('currencyCode').optional().isString().bail().trim().toUpperCase().matches(/^[A-Z]{3}$/).withMessage('La moneda es un código ISO de 3 letras'),
  dateRule(body('startDate').optional(), 'La fecha de inicio'),
  dateRule(nullable('endDate'), 'La fecha de fin'),
  nullable('notes').isString().bail().trim().isLength({ max: 1000 }).withMessage('Las notas admiten máximo 1000 caracteres'),
];

const createServiceRules = [
  uuidParam('id'),
  nameRule(body('name')),
  body('categoryId').isUUID().withMessage('Elige la categoría de ingreso'),
  money(body('subtotal'), 'El subtotal'),
  cycleRule(body('billingCycle')),
  ...common,
];

const updateServiceRules = [
  uuidParam('id'),
  nameRule(body('name').optional()),
  body('categoryId').optional().isUUID().withMessage('categoryId no es un identificador válido'),
  money(body('subtotal').optional(), 'El subtotal'),
  cycleRule(body('billingCycle').optional()),
  ...common,
];

const serviceStatusRules = [
  uuidParam('id'),
  body('status').isIn(['active', 'paused', 'ended']).withMessage('El estado debe ser: active, paused o ended'),
  dateRule(nullable('date'), 'La fecha'),
];

const listServicesRules = [
  ...paginationRules,
  query('status').optional().isIn(RECURRING_SERVICE_STATUSES).withMessage(`El estado debe ser: ${RECURRING_SERVICE_STATUSES.join(', ')}`),
  query('contractId').optional().isUUID().withMessage('contractId no es un identificador válido'),
  query('clientId').optional().isUUID().withMessage('clientId no es un identificador válido'),
  query('currencyCode').optional().isString().bail().toUpperCase().matches(/^[A-Z]{3}$/).withMessage('La moneda es un código ISO de 3 letras'),
  query('includeEnded').optional().isBoolean().withMessage('includeEnded debe ser true o false').toBoolean(),
];

const contractServicesRules = [uuidParam('id'), ...listServicesRules];

/** Cobros recurrentes (17.3): hasta qué fecha generar (hoy por defecto). */
const untilRule = (chain) => dateRule(chain.optional({ values: 'null' }), 'until');
const previewChargesRules = [untilRule(query('until'))];
const generateChargesRules = [untilRule(body('until'))];

module.exports = {
  createServiceRules,
  updateServiceRules,
  serviceStatusRules,
  listServicesRules,
  contractServicesRules,
  previewChargesRules,
  generateChargesRules,
  idRules: [uuidParam('id')],
};
