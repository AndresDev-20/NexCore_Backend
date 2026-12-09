'use strict';

/** Validaciones de los gastos personales: retiros del dueño (Fase 31, tarea 31.1). */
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

const listRules = [
  ...paginationRules,
  query('accountId').optional().isUUID().withMessage('accountId no es un identificador válido'),
  query('categoryId').optional().isUUID().withMessage('categoryId no es un identificador válido'),
  query('status').optional().isIn(['confirmed', 'void']).withMessage('El estado debe ser confirmed o void'),
  query('order').optional().isIn(['asc', 'desc']),
  query('includeReversals').optional().isBoolean().withMessage('includeReversals debe ser true o false').toBoolean(),
  query('search').optional().isString().bail().trim().isLength({ max: 100 }).withMessage('La búsqueda admite máximo 100 caracteres'),
  dateQuery('dateFrom'),
  dateQuery('dateTo'),
];

const createRules = [
  body('financialAccountId').isUUID().withMessage('Elige la cuenta de donde salió el dinero'),
  body('categoryId').isUUID().withMessage('Elige la categoría'),
  moneyRule(body('amount'), 'El monto'),
  body('withdrawalDate').optional().isISO8601({ strict: true }).withMessage('La fecha debe tener el formato AAAA-MM-DD').bail().customSanitizer((v) => String(v).slice(0, 10)),
  body('description').isString().withMessage('Escribe en qué se gastó').bail().trim().isLength({ min: 2, max: 300 }).withMessage('La descripción debe tener entre 2 y 300 caracteres'),
  body('notes').optional({ values: 'null' }).isString().withMessage('Las notas deben ser texto').bail().trim().isLength({ max: 1000 }).withMessage('Las notas admiten máximo 1000 caracteres'),
  body('exchangeRate')
    .optional({ values: 'null' })
    .customSanitizer(toText)
    .isString()
    .bail()
    .trim()
    .matches(/^\d{1,12}(\.\d{1,6})?$/)
    .withMessage('La tasa debe ser un número positivo con máximo 6 decimales'),
];

const voidRules = [
  uuidParam('id'),
  body('reason').isString().withMessage('Escribe el motivo de la anulación').bail().trim().isLength({ min: 5, max: 500 }).withMessage('El motivo debe tener entre 5 y 500 caracteres'),
];

module.exports = { listRules, createRules, voidRules, idRules: [uuidParam('id')] };
