'use strict';

const { body, query } = require('express-validator');
const { paginationRules, uuidParam } = require('./common.validator');
const { ACTIVITY_TYPES } = require('../constants/clients');

const emptyToNull = (value) =>
  value === null || (typeof value === 'string' && value.trim() === '') ? null : value;

/** Campo opcional que se puede vaciar con '' o null. */
const nullable = (field) => body(field).optional().customSanitizer(emptyToNull).if((value) => value !== null);

const nullableText = (field, max, label) =>
  nullable(field)
    .isString()
    .withMessage(`${label} debe ser texto`)
    .bail()
    .trim()
    .isLength({ max })
    .withMessage(`${label} admite máximo ${max} caracteres`);

/**
 * Fecha y hora con zona horaria explícita (Z o ±HH:MM), p. ej.
 * 2026-11-20T15:00:00-05:00. Sin zona sería ambigua.
 */
const dateTimeRule = (chain, label) =>
  chain
    .isISO8601({ strict: true })
    .withMessage(`${label} debe ser una fecha y hora ISO 8601`)
    .bail()
    .matches(/T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/)
    .withMessage(`${label} debe incluir la hora y la zona horaria (p. ej. 2026-11-20T15:00:00-05:00)`);

const subjectRule = (chain) =>
  chain
    .isString()
    .withMessage('El asunto debe ser texto')
    .bail()
    .trim()
    .customSanitizer((value) => value.replace(/\s+/g, ' '))
    .isLength({ min: 3, max: 160 })
    .withMessage('El asunto debe tener entre 3 y 160 caracteres');

const typeRule = (chain) => chain.isIn(ACTIVITY_TYPES).withMessage(`El tipo debe ser: ${ACTIVITY_TYPES.join(', ')}`);

const commonOptional = [
  nullable('opportunityId').isUUID().withMessage('opportunityId no es un identificador válido'),
  nullable('contactId').isUUID().withMessage('contactId no es un identificador válido'),
  nullableText('details', 2000, 'El detalle'),
  nullableText('outcome', 1000, 'El resultado'),
  dateTimeRule(nullable('scheduledAt'), 'La fecha programada'),
  body('assignedUserId').optional().isUUID().withMessage('assignedUserId no es un identificador válido'),
];

const listActivitiesRules = [
  ...paginationRules,
  query('clientId').optional().isUUID().withMessage('clientId no es un identificador válido'),
  query('opportunityId').optional().isUUID().withMessage('opportunityId no es un identificador válido'),
  query('contactId').optional().isUUID().withMessage('contactId no es un identificador válido'),
  query('type').optional().isIn(ACTIVITY_TYPES),
  query('status')
    .optional()
    .isIn(['pending', 'overdue', 'open', 'done'])
    .withMessage('status debe ser pending, overdue, open o done'),
  query('assignedTo')
    .optional()
    .custom((value) => value === 'me' || /^[0-9a-f-]{36}$/i.test(value))
    .withMessage('assignedTo debe ser "me" o un identificador de usuario'),
  query('from').optional().isISO8601().withMessage('from debe ser una fecha ISO 8601'),
  query('to').optional().isISO8601().withMessage('to debe ser una fecha ISO 8601'),
];

const createActivityRules = [
  body('clientId').isUUID().withMessage('Elige el cliente'),
  typeRule(body('type')),
  subjectRule(body('subject')),
  dateTimeRule(body('completedAt').optional(), 'La fecha de realización'),
  ...commonOptional,
];

const updateActivityRules = [
  uuidParam('id'),
  typeRule(body('type').optional()),
  subjectRule(body('subject').optional()),
  body('clientId').not().exists().withMessage('Una actividad no cambia de cliente'),
  body('completedAt').not().exists().withMessage('Para marcarla como realizada usa POST /activities/:id/complete'),
  ...commonOptional,
];

const completeActivityRules = [
  uuidParam('id'),
  nullableText('outcome', 1000, 'El resultado'),
  dateTimeRule(body('completedAt').optional(), 'La fecha de realización'),
];

const activityIdRules = [uuidParam('id')];

module.exports = {
  listActivitiesRules,
  createActivityRules,
  updateActivityRules,
  completeActivityRules,
  activityIdRules,
};
