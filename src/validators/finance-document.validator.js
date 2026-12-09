'use strict';

/**
 * Validaciones comunes de los documentos financieros: cuentas por cobrar
 * (13.2, tercero `clientId`) y por pagar (13.3, tercero `vendorId`).
 */
const { body, query } = require('express-validator');
const { paginationRules, searchRule, sortRules, uuidParam } = require('./common.validator');
const { DOCUMENT_STATUSES } = require('../constants/finance');

const emptyToNull = (value) =>
  value === null || (typeof value === 'string' && value.trim() === '') ? null : value;
const nullable = (field) => body(field).optional().customSanitizer(emptyToNull).if((value) => value !== null);

const nullableText = (field, max, label) =>
  nullable(field)
    .isString()
    .withMessage(`${label} debe ser texto`)
    .bail()
    .trim()
    .isLength({ max })
    .withMessage(`${label} admite máximo ${max} caracteres`);

/** Importe >= 0 con máximo 2 decimales, como texto (nunca Number). */
const moneyRule = (chain, label) =>
  chain
    .customSanitizer((value) => (typeof value === 'number' ? String(value) : value))
    .isString()
    .withMessage(`${label} debe ser un número`)
    .bail()
    .trim()
    .matches(/^\d{1,16}(\.\d{1,2})?$/)
    .withMessage(`${label} debe ser un número positivo con máximo 2 decimales (use punto decimal)`);

const dateRule = (chain, label) =>
  chain
    .isISO8601({ strict: true })
    .withMessage(`${label} debe tener el formato AAAA-MM-DD`)
    .bail()
    .customSanitizer((value) => String(value).slice(0, 10));

const conceptRule = (chain) =>
  chain
    .isString()
    .withMessage('El concepto debe ser texto')
    .bail()
    .trim()
    .customSanitizer((value) => value.replace(/\s+/g, ' '))
    .isLength({ min: 3, max: 200 })
    .withMessage('El concepto debe tener entre 3 y 200 caracteres');

const editable = [
  nullable('projectId').isUUID().withMessage('projectId no es un identificador válido'),
  nullableText('notes', 1000, 'Las notas'),
  nullableText('externalInvoiceNumber', 60, 'El número de factura'),
  dateRule(body('issueDate').optional(), 'La fecha de emisión'),
  dateRule(body('dueDate').optional(), 'La fecha de vencimiento'),
  body('currencyCode').optional().isString().bail().trim().toUpperCase().matches(/^[A-Z]{3}$/).withMessage('La moneda es un código ISO de 3 letras'),
  moneyRule(body('taxAmount').optional(), 'El IVA'),
];

/** Tasa a la moneda base para emitir (opcional: si no, la registrada del día). */
const rateRule = () =>
  body('exchangeRate')
    .optional({ values: 'null' })
    .customSanitizer((value) => (typeof value === 'number' ? String(value) : value))
    .isString()
    .withMessage('La tasa debe ser un número')
    .bail()
    .trim()
    .matches(/^\d{1,12}(\.\d{1,6})?$/)
    .withMessage('La tasa debe ser un número con máximo 6 decimales (use punto decimal)')
    .bail()
    .custom((value) => /[1-9]/.test(value))
    .withMessage('La tasa debe ser mayor que cero');

const LIST_STATUSES = [...DOCUMENT_STATUSES, 'open', 'overdue', 'incurred'];

/**
 * @param {string} partyField     'clientId' | 'vendorId'
 * @param {string} partyMessage   mensaje cuando falta el tercero
 * @param {string} categoryMessage mensaje cuando falta la categoría
 * @param {{ serverLink?: boolean, recurringLink?: boolean }} [options] por pagar: `serverId`; por cobrar: filtros de cobros recurrentes
 */
function documentRules(partyField, partyMessage, categoryMessage, { serverLink = false, recurringLink = false } = {}) {
  const serverBody = serverLink ? [nullable('serverId').isUUID().withMessage('serverId no es un identificador válido')] : [];
  const serverQuery = serverLink ? [query('serverId').optional().isUUID().withMessage('serverId no es un identificador válido')] : [];
  const recurringQuery = recurringLink
    ? [
        query('recurringServiceId').optional().isUUID().withMessage('recurringServiceId no es un identificador válido'),
        query('recurring').optional().isBoolean().withMessage('recurring debe ser true o false').toBoolean(),
      ]
    : [];

  const listDocsRules = [
    ...paginationRules,
    searchRule,
    ...sortRules(['issueDate', 'dueDate', 'total', 'code', 'createdAt']),
    query('status').optional().isIn(LIST_STATUSES).withMessage(`El estado debe ser: ${LIST_STATUSES.join(', ')}`),
    query(partyField).optional().isUUID().withMessage(`${partyField} no es un identificador válido`),
    query('projectId').optional().isUUID().withMessage('projectId no es un identificador válido'),
    ...serverQuery,
    ...recurringQuery,
    query('categoryId').optional().isUUID().withMessage('categoryId no es un identificador válido'),
    query('currencyCode').optional().isString().bail().toUpperCase().matches(/^[A-Z]{3}$/).withMessage('La moneda es un código ISO de 3 letras'),
    ...['issueFrom', 'issueTo', 'dueFrom', 'dueTo'].map((field) =>
      query(field).optional().isISO8601({ strict: true }).withMessage(`${field} debe tener el formato AAAA-MM-DD`).bail().customSanitizer((v) => String(v).slice(0, 10))
    ),
  ];

  const createDocRules = [
    body(partyField).isUUID().withMessage(partyMessage),
    body('categoryId').isUUID().withMessage(categoryMessage),
    conceptRule(body('concept')),
    moneyRule(body('subtotal'), 'El subtotal'),
    ...editable,
    ...serverBody,
    // "Guardar y emitir" en un paso (exige además finance.approve) y la tasa para emitir.
    body('issue').optional().isBoolean({ strict: true }).withMessage('issue debe ser true o false'),
    rateRule(),
  ];

  const updateDocRules = [
    uuidParam('id'),
    body(partyField).optional().isUUID().withMessage(`${partyField} no es un identificador válido`),
    body('categoryId').optional().isUUID().withMessage('categoryId no es un identificador válido'),
    conceptRule(body('concept').optional()),
    moneyRule(body('subtotal').optional(), 'El subtotal'),
    ...editable,
    ...serverBody,
  ];

  const issueDocRules = [uuidParam('id'), rateRule()];

  const voidDocRules = [
    uuidParam('id'),
    body('reason')
      .isString()
      .withMessage('Escribe el motivo de la anulación')
      .bail()
      .trim()
      .isLength({ min: 5, max: 500 })
      .withMessage('El motivo debe tener entre 5 y 500 caracteres'),
  ];

  const idRules = [uuidParam('id')];

  return {
    listRules: listDocsRules,
    createRules: createDocRules,
    updateRules: updateDocRules,
    issueRules: issueDocRules,
    voidRules: voidDocRules,
    idRules,
  };
}

module.exports = { documentRules };
