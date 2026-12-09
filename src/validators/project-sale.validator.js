'use strict';

/** Validaciones de las ventas de proyectos (Fase 32, tarea 32.1). */
const { body, query } = require('express-validator');
const { paginationRules, uuidParam } = require('./common.validator');
const { CONTRACT_TYPES, SERVICE_BILLING_CYCLES } = require('../constants/contracts');
const { MAX_INSTALLMENTS, SALE_STATUSES } = require('../constants/projects');

const toText = (value) => (typeof value === 'number' ? String(value) : value);
const MONEY = /^\d{1,16}(\.\d{1,2})?$/;

const money = (chain, label, { positive = true } = {}) => {
  let rule = chain
    .customSanitizer(toText)
    .isString()
    .withMessage(`${label} debe ser un número`)
    .bail()
    .trim()
    .matches(MONEY)
    .withMessage(`${label} debe ser un número con máximo 2 decimales (use punto decimal)`)
    .bail();
  if (positive) rule = rule.custom((value) => /[1-9]/.test(value)).withMessage(`${label} debe ser mayor que cero`);
  return rule;
};

const date = (chain, label) =>
  chain.isISO8601({ strict: true }).withMessage(`${label} debe tener el formato AAAA-MM-DD`).bail().customSanitizer((v) => String(v).slice(0, 10));

const nullableDate = (field, label) => date(body(field).optional({ values: 'null' }), label);

const rate = body('exchangeRate')
  .optional({ values: 'null' })
  .customSanitizer(toText)
  .isString()
  .bail()
  .trim()
  .matches(/^\d{1,12}(\.\d{1,6})?$/)
  .withMessage('La tasa debe ser un número positivo con máximo 6 decimales');

const installmentRules = (required) => [
  (required ? body('installments') : body('installments').optional())
    .isArray({ min: required ? 1 : 0, max: MAX_INSTALLMENTS })
    .withMessage(`El plan de pagos admite de ${required ? 1 : 0} a ${MAX_INSTALLMENTS} cuotas`),
  date(body('installments.*.dueDate'), 'El vencimiento de la cuota'),
  money(body('installments.*.amount'), 'El monto de la cuota'),
  body('installments.*.concept').optional({ values: 'null' }).isString().bail().trim().isLength({ min: 2, max: 200 }).withMessage('El concepto de la cuota debe tener entre 2 y 200 caracteres'),
];

const listRules = [
  ...paginationRules,
  query('projectId').optional().isUUID().withMessage('projectId no es un identificador válido'),
  query('clientId').optional().isUUID().withMessage('clientId no es un identificador válido'),
  query('status').optional().isIn(SALE_STATUSES).withMessage(`El estado debe ser: ${SALE_STATUSES.join(', ')}`),
  query('sort').optional().isIn(['saleDate', 'code', 'agreedPrice', 'createdAt']),
  query('order').optional().isIn(['asc', 'desc']),
  query('search').optional().isString().bail().trim().isLength({ max: 100 }).withMessage('La búsqueda admite máximo 100 caracteres'),
];

const createRules = [
  body('projectId').isUUID().withMessage('Elige el proyecto'),
  body('clientId').isUUID().withMessage('Elige el cliente'),
  body('opportunityId').optional({ values: 'null' }).isUUID().withMessage('opportunityId no es un identificador válido'),
  body('categoryId').optional({ values: 'null' }).isUUID().withMessage('categoryId no es un identificador válido'),
  date(body('saleDate').optional(), 'La fecha de la venta'),
  body('currencyCode').optional().isString().bail().toUpperCase().matches(/^[A-Z]{3}$/).withMessage('La moneda es un código ISO de 3 letras'),
  money(body('agreedPrice'), 'El precio acordado', { positive: false }),
  nullableDate('startDate', 'La fecha de inicio'),
  nullableDate('estimatedDeliveryDate', 'La entrega estimada'),
  body('notes').optional({ values: 'null' }).isString().bail().trim().isLength({ max: 1000 }).withMessage('Las notas admiten máximo 1000 caracteres'),
  rate,
  ...installmentRules(false),
  // Contrato de mensualidad (hosting, nube y mantenimiento).
  body('recurring').optional({ values: 'null' }).isObject().withMessage('recurring debe ser un objeto'),
  body('recurring.contractTitle').optional({ values: 'null' }).isString().bail().trim().isLength({ min: 3, max: 200 }).withMessage('El título del contrato debe tener entre 3 y 200 caracteres'),
  body('recurring.contractType').optional({ values: 'null' }).isIn(CONTRACT_TYPES).withMessage(`El tipo de contrato debe ser: ${CONTRACT_TYPES.join(', ')}`),
  body('recurring.name').if(body('recurring').exists({ values: 'null' })).isString().withMessage('Escribe qué se cobra (p. ej., Hosting y mantenimiento)').bail().trim().isLength({ min: 3, max: 150 }).withMessage('El nombre del servicio debe tener entre 3 y 150 caracteres'),
  money(body('recurring.amount').if(body('recurring').exists({ values: 'null' })), 'El valor de la mensualidad'),
  money(body('recurring.taxAmount').optional({ values: 'null' }), 'El IVA de la mensualidad', { positive: false }),
  body('recurring.billingCycle').if(body('recurring').exists({ values: 'null' })).isIn(SERVICE_BILLING_CYCLES).withMessage(`La periodicidad debe ser: ${SERVICE_BILLING_CYCLES.join(', ')}`),
  date(body('recurring.startDate').if(body('recurring').exists({ values: 'null' })), 'El primer cobro de la mensualidad'),
  body('recurring.categoryId').optional({ values: 'null' }).isUUID().withMessage('La categoría de la mensualidad no es válida'),
  body('recurring.currencyCode').optional().isString().bail().toUpperCase().matches(/^[A-Z]{3}$/).withMessage('La moneda es un código ISO de 3 letras'),
];

const updateRules = [
  uuidParam('id'),
  nullableDate('startDate', 'La fecha de inicio'),
  nullableDate('estimatedDeliveryDate', 'La entrega estimada'),
  body('notes').optional({ values: 'null' }).isString().bail().trim().isLength({ max: 1000 }).withMessage('Las notas admiten máximo 1000 caracteres'),
];

const deliverRules = [uuidParam('id'), date(body('actualDeliveryDate').optional(), 'La entrega real')];

const installmentsRules = [uuidParam('id'), ...installmentRules(true), rate, body('categoryId').optional({ values: 'null' }).isUUID().withMessage('categoryId no es un identificador válido')];

const cancelRules = [
  uuidParam('id'),
  body('reason').isString().withMessage('Escribe el motivo de la cancelación').bail().trim().isLength({ min: 5, max: 500 }).withMessage('El motivo debe tener entre 5 y 500 caracteres'),
];

module.exports = { listRules, createRules, updateRules, deliverRules, installmentsRules, cancelRules, idRules: [uuidParam('id')] };
