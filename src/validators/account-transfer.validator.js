'use strict';

/** Validaciones de traslados, saldos, movimientos y resumen financiero (Fase 13, tarea 13.5). */
const { body, query } = require('express-validator');
const { paginationRules, uuidParam } = require('./common.validator');

const toText = (value) => (typeof value === 'number' ? String(value) : value);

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

const dateQuery = (field) =>
  query(field).optional().isISO8601({ strict: true }).withMessage(`${field} debe tener el formato AAAA-MM-DD`).bail().customSanitizer((v) => String(v).slice(0, 10));

const optionalText = (field, max, label) =>
  body(field).optional({ values: 'null' }).isString().withMessage(`${label} debe ser texto`).bail().trim().isLength({ max }).withMessage(`${label} admite máximo ${max} caracteres`);

const listTransfersRules = [
  ...paginationRules,
  query('accountId').optional().isUUID().withMessage('accountId no es un identificador válido'),
  query('status').optional().isIn(['confirmed', 'void']).withMessage('El estado debe ser confirmed o void'),
  query('order').optional().isIn(['asc', 'desc']),
  query('includeReversals').optional().isBoolean().withMessage('includeReversals debe ser true o false').toBoolean(),
  dateQuery('dateFrom'),
  dateQuery('dateTo'),
];

const createTransferRules = [
  body('fromAccountId').isUUID().withMessage('Elige la cuenta de origen'),
  body('toAccountId').isUUID().withMessage('Elige la cuenta destino'),
  moneyRule(body('amountFrom'), 'El monto que sale'),
  moneyRule(body('amountTo').optional({ values: 'null' }), 'El monto que llega'),
  body('transferDate').optional().isISO8601({ strict: true }).withMessage('La fecha debe tener el formato AAAA-MM-DD').bail().customSanitizer((v) => String(v).slice(0, 10)),
  optionalText('reference', 100, 'La referencia'),
  optionalText('notes', 1000, 'Las notas'),
];

const voidTransferRules = [
  uuidParam('id'),
  body('reason').isString().withMessage('Escribe el motivo de la anulación').bail().trim().isLength({ min: 5, max: 500 }).withMessage('El motivo debe tener entre 5 y 500 caracteres'),
];

const balancesRules = [
  query('date').optional().isISO8601({ strict: true }).withMessage('date debe tener el formato AAAA-MM-DD').bail().customSanitizer((v) => String(v).slice(0, 10)),
  query('includeInactive').optional().isBoolean().withMessage('includeInactive debe ser true o false').toBoolean(),
];

const periodRules = [dateQuery('dateFrom'), dateQuery('dateTo')];
const movementsRules = [uuidParam('id'), ...periodRules];
const idRules = [uuidParam('id')];

module.exports = { listTransfersRules, createTransferRules, voidTransferRules, balancesRules, movementsRules, periodRules, idRules };
