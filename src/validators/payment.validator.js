'use strict';

/** Validaciones de pagos y su aplicación (Fase 13, tarea 13.4). */
const { body, query } = require('express-validator');
const { paginationRules, searchRule, sortRules, uuidParam } = require('./common.validator');
const { documentRules } = require('./finance-document.validator');
const { ALLOCATION_KINDS, PAYMENT_DIRECTIONS, PAYMENT_STATUSES, WITHHOLDING_TYPES } = require('../constants/finance');

const emptyToNull = (value) =>
  value === null || (typeof value === 'string' && value.trim() === '') ? null : value;
const nullable = (field) => body(field).optional().customSanitizer(emptyToNull).if((value) => value !== null);
const toText = (value) => (typeof value === 'number' ? String(value) : value);

const nullableText = (field, max, label) =>
  nullable(field).isString().withMessage(`${label} debe ser texto`).bail().trim().isLength({ max }).withMessage(`${label} admite máximo ${max} caracteres`);

/** Importe > 0 con máximo 2 decimales, como texto (nunca Number). */
const moneyRule = (chain, label) =>
  chain
    .customSanitizer(toText)
    .isString()
    .withMessage(`${label} debe ser un número`)
    .bail()
    .trim()
    .matches(/^\d{1,16}(\.\d{1,2})?$/)
    .withMessage(`${label} debe ser un número positivo con máximo 2 decimales (use punto decimal)`)
    .bail()
    .custom((value) => /[1-9]/.test(value))
    .withMessage(`${label} debe ser mayor que cero`);

/** Tasa > 0 con máximo 6 decimales. */
const rateRule = (chain) =>
  chain
    .optional({ values: 'null' })
    .customSanitizer(toText)
    .isString()
    .withMessage('La tasa debe ser un número')
    .bail()
    .trim()
    .matches(/^\d{1,12}(\.\d{1,6})?$/)
    .withMessage('La tasa debe ser un número con máximo 6 decimales (use punto decimal)')
    .bail()
    .custom((value) => /[1-9]/.test(value))
    .withMessage('La tasa debe ser mayor que cero');

const dateRule = (chain, label) =>
  chain.isISO8601({ strict: true }).withMessage(`${label} debe tener el formato AAAA-MM-DD`).bail().customSanitizer((value) => String(value).slice(0, 10));

const allocationRules = (prefix) => [
  body(`${prefix}.*.documentId`).isUUID().withMessage('Elige el documento'),
  body(`${prefix}.*.kind`).optional().isIn(ALLOCATION_KINDS).withMessage('El tipo debe ser cash (dinero) o withholding (retención)'),
  body(`${prefix}.*.withholdingType`)
    .if(body(`${prefix}.*.kind`).equals('withholding'))
    .isIn(WITHHOLDING_TYPES)
    .withMessage(`Tipo de retención: ${WITHHOLDING_TYPES.join(', ')}`),
  moneyRule(body(`${prefix}.*.amount`), 'El valor aplicado'),
  rateRule(body(`${prefix}.*.exchangeRate`)),
];

const allocationsList = (required) =>
  (required ? body('allocations') : body('allocations').optional())
    .isArray({ min: required ? 1 : 0, max: 50 })
    .withMessage(required ? 'Indica al menos un documento (máximo 50)' : 'allocations debe ser una lista (máximo 50)');

const header = (optional) => {
  const maybe = (chain) => (optional ? chain.optional() : chain);
  return [
    maybe(body('financialAccountId')).isUUID().withMessage('Elige la cuenta'),
    moneyRule(maybe(body('amount')), 'El monto'),
    dateRule(body('paymentDate').optional(), 'La fecha del pago'),
    nullable('paymentMethodId').isUUID().withMessage('paymentMethodId no es un identificador válido'),
    nullableText('reference', 100, 'La referencia'),
    nullableText('notes', 1000, 'Las notas'),
  ];
};

const listPaymentsRules = [
  ...paginationRules,
  searchRule,
  ...sortRules(['paymentDate', 'amount', 'code', 'createdAt']),
  query('direction').optional().isIn(PAYMENT_DIRECTIONS).withMessage('direction debe ser incoming o outgoing'),
  query('status').optional().isIn(PAYMENT_STATUSES).withMessage(`El estado debe ser: ${PAYMENT_STATUSES.join(', ')}`),
  ...['clientId', 'vendorId', 'financialAccountId'].map((f) => query(f).optional().isUUID().withMessage(`${f} no es un identificador válido`)),
  ...['dateFrom', 'dateTo'].map((f) =>
    query(f).optional().isISO8601({ strict: true }).withMessage(`${f} debe tener el formato AAAA-MM-DD`).bail().customSanitizer((v) => String(v).slice(0, 10))
  ),
  query('includeReversals').optional().isBoolean().withMessage('includeReversals debe ser true o false').toBoolean(),
  query('withUnapplied').optional().isBoolean().withMessage('withUnapplied debe ser true o false').toBoolean(),
];

const createPaymentRules = [
  body('direction').isIn(PAYMENT_DIRECTIONS).withMessage('direction debe ser incoming (recibo) o outgoing (egreso)'),
  body('clientId').if(body('direction').equals('incoming')).isUUID().withMessage('Elige el cliente'),
  body('vendorId').if(body('direction').equals('outgoing')).isUUID().withMessage('Elige el proveedor'),
  body('clientId').if(body('direction').equals('outgoing')).not().exists().withMessage('Un egreso es a un proveedor, no a un cliente'),
  body('vendorId').if(body('direction').equals('incoming')).not().exists().withMessage('Un recibo es de un cliente, no de un proveedor'),
  ...header(false),
  allocationsList(false),
  ...allocationRules('allocations'),
  // "Guardar y confirmar" en un paso (exige además finance.approve) y la tasa a la moneda base.
  body('confirm').optional().isBoolean({ strict: true }).withMessage('confirm debe ser true o false'),
  rateRule(body('exchangeRate')),
];

const updatePaymentRules = [
  uuidParam('id'),
  body('direction').not().exists().withMessage('La dirección del pago no cambia: elimina el borrador y crea otro'),
  body('clientId').optional().isUUID().withMessage('clientId no es un identificador válido'),
  body('vendorId').optional().isUUID().withMessage('vendorId no es un identificador válido'),
  ...header(true),
  allocationsList(false),
  ...allocationRules('allocations'),
];

const confirmPaymentRules = [uuidParam('id'), rateRule(body('exchangeRate'))];
const allocatePaymentRules = [uuidParam('id'), allocationsList(true), ...allocationRules('allocations')];
const voidPaymentRules = [
  uuidParam('id'),
  body('reason').isString().withMessage('Escribe el motivo de la anulación').bail().trim().isLength({ min: 5, max: 500 }).withMessage('El motivo debe tener entre 5 y 500 caracteres'),
];
const idRules = [uuidParam('id')];

/** POST /payables/paid: la cuenta por pagar (mismas reglas) + el egreso. */
const paidExpenseRules = [
  ...documentRules('vendorId', 'Elige el proveedor', 'Elige la categoría de gasto', { serverLink: true }).createRules,
  rateRule(body('exchangeRate')),
  body('payment').isObject().withMessage('Indica con qué cuenta se pagó'),
  body('payment.financialAccountId').isUUID().withMessage('Elige la cuenta con la que se pagó'),
  dateRule(body('payment.paymentDate').optional(), 'La fecha del pago'),
  body('payment.paymentMethodId').optional({ values: 'null' }).isUUID().withMessage('paymentMethodId no es un identificador válido'),
  body('payment.reference').optional({ values: 'null' }).isString().bail().trim().isLength({ max: 100 }).withMessage('La referencia admite máximo 100 caracteres'),
  body('payment.notes').optional({ values: 'null' }).isString().bail().trim().isLength({ max: 1000 }).withMessage('Las notas admiten máximo 1000 caracteres'),
  rateRule(body('payment.allocationRate')),
  rateRule(body('payment.exchangeRate')),
];

module.exports = {
  listPaymentsRules,
  createPaymentRules,
  updatePaymentRules,
  confirmPaymentRules,
  allocatePaymentRules,
  voidPaymentRules,
  paidExpenseRules,
  idRules,
};
