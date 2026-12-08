'use strict';

/** Validaciones de contratos (Fase 17, tarea 17.1). */
const { body, query } = require('express-validator');
const { paginationRules, searchRule, sortRules, uuidParam } = require('./common.validator');
const { CONTRACT_STATUSES, CONTRACT_TYPES } = require('../constants/contracts');

const emptyToNull = (value) => (value === null || (typeof value === 'string' && value.trim() === '') ? null : value);
const nullable = (field) => body(field).optional().customSanitizer(emptyToNull).if((value) => value !== null);

const dateField = (field, label) =>
  nullable(field).isISO8601({ strict: true }).withMessage(`${label} debe tener el formato AAAA-MM-DD`).bail().customSanitizer((v) => String(v).slice(0, 10));

const titleRule = (chain) =>
  chain
    .isString()
    .withMessage('El título debe ser texto')
    .bail()
    .trim()
    .customSanitizer((value) => value.replace(/\s+/g, ' '))
    .isLength({ min: 3, max: 200 })
    .withMessage('El título debe tener entre 3 y 200 caracteres');

const typeRule = (chain) => chain.isIn(CONTRACT_TYPES).withMessage(`El tipo debe ser: ${CONTRACT_TYPES.join(', ')}`);

const optionalFields = [
  nullable('projectId').isUUID().withMessage('projectId no es un identificador válido'),
  nullable('ownerUserId').isUUID().withMessage('ownerUserId no es un identificador válido'),
  dateField('signedOn', 'La fecha de firma'),
  dateField('startDate', 'La fecha de inicio'),
  dateField('endDate', 'La fecha de fin'),
  body('autoRenew').optional().isBoolean({ strict: true }).withMessage('autoRenew debe ser true o false'),
  nullable('renewalMonths').isInt({ min: 1, max: 60 }).withMessage('Los meses de renovación deben ser un entero entre 1 y 60').toInt(),
  nullable('noticeDays').isInt({ min: 0, max: 365 }).withMessage('Los días de aviso deben ser un entero entre 0 y 365').toInt(),
  nullable('contractValue')
    .customSanitizer((value) => (typeof value === 'number' ? String(value) : value))
    .isString()
    .withMessage('El valor debe ser un número')
    .bail()
    .trim()
    .matches(/^\d{1,16}(\.\d{1,2})?$/)
    .withMessage('El valor debe ser un número positivo con máximo 2 decimales (use punto decimal)'),
  nullable('currencyCode').isString().bail().trim().toUpperCase().matches(/^[A-Z]{3}$/).withMessage('La moneda es un código ISO de 3 letras'),
  nullable('terms').isString().withMessage('Las condiciones deben ser texto').bail().trim().isLength({ max: 10000 }).withMessage('Las condiciones admiten máximo 10.000 caracteres'),
  nullable('notes').isString().withMessage('Las notas deben ser texto').bail().trim().isLength({ max: 1000 }).withMessage('Las notas admiten máximo 1000 caracteres'),
];

const listContractsRules = [
  ...paginationRules,
  searchRule,
  ...sortRules(['code', 'startDate', 'endDate', 'createdAt']),
  query('status').optional().isIn(CONTRACT_STATUSES).withMessage(`El estado debe ser: ${CONTRACT_STATUSES.join(', ')}`),
  query('type').optional().isIn(CONTRACT_TYPES).withMessage(`El tipo debe ser: ${CONTRACT_TYPES.join(', ')}`),
  ...['clientId', 'projectId', 'ownerUserId'].map((f) => query(f).optional().isUUID().withMessage(`${f} no es un identificador válido`)),
  query('endsBefore').optional().isISO8601({ strict: true }).withMessage('endsBefore debe tener el formato AAAA-MM-DD').bail().customSanitizer((v) => String(v).slice(0, 10)),
  query('includeClosed').optional().isBoolean().withMessage('includeClosed debe ser true o false').toBoolean(),
];

const createContractRules = [
  body('clientId').isUUID().withMessage('Elige el cliente'),
  titleRule(body('title')),
  typeRule(body('type')),
  ...optionalFields,
];

const updateContractRules = [
  uuidParam('id'),
  body('clientId').optional().isUUID().withMessage('clientId no es un identificador válido'),
  titleRule(body('title').optional()),
  typeRule(body('type').optional()),
  ...optionalFields,
];

const statusRules = [
  uuidParam('id'),
  body('status').isIn(['active', 'suspended', 'ended', 'cancelled']).withMessage('El estado debe ser: active, suspended, ended o cancelled'),
  dateField('date', 'La fecha'),
  nullable('reason').isString().bail().trim().isLength({ min: 5, max: 500 }).withMessage('El motivo debe tener entre 5 y 500 caracteres'),
];

const renewalsRules = [query('days').optional().isInt({ min: 0, max: 366 }).withMessage('days debe ser un entero entre 0 y 366').toInt()];

module.exports = { listContractsRules, createContractRules, updateContractRules, statusRules, renewalsRules, idRules: [uuidParam('id')] };
