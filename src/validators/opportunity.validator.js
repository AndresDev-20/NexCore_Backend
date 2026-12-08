'use strict';

const { body, query } = require('express-validator');
const { paginationRules, searchRule, sortRules, uuidParam } = require('./common.validator');
const { OPPORTUNITY_STAGES, OPEN_STAGES } = require('../constants/clients');

const emptyToNull = (value) =>
  value === null || (typeof value === 'string' && value.trim() === '') ? null : value;

/** Campo opcional que se puede vaciar con '' o null. */
const nullable = (field) => body(field).optional().customSanitizer(emptyToNull).if((value) => value !== null);

const dateRule = (chain, label) =>
  chain
    .isISO8601({ strict: true })
    .withMessage(`${label} debe tener el formato AAAA-MM-DD`)
    .bail()
    .customSanitizer((value) => String(value).slice(0, 10));

/** Importe: texto decimal positivo con máximo 2 decimales (nunca número de JS). */
const amountRule = (chain) =>
  chain
    .customSanitizer((value) => (typeof value === 'number' ? String(value) : value))
    .isString()
    .withMessage('El valor debe ser un número')
    .bail()
    .trim()
    .matches(/^\d{1,16}(\.\d{1,2})?$/)
    .withMessage('El valor debe ser un número positivo con máximo 2 decimales (use punto decimal)');

const titleRule = (chain) =>
  chain
    .isString()
    .withMessage('El título debe ser texto')
    .bail()
    .trim()
    .customSanitizer((value) => value.replace(/\s+/g, ' '))
    .isLength({ min: 3, max: 160 })
    .withMessage('El título debe tener entre 3 y 160 caracteres');

const probabilityRule = (chain) =>
  chain.isInt({ min: 0, max: 100 }).withMessage('La probabilidad es un entero entre 0 y 100').toInt();

const commonOptional = [
  nullable('description')
    .isString()
    .bail()
    .trim()
    .isLength({ max: 1000 })
    .withMessage('La descripción admite máximo 1000 caracteres'),
  amountRule(nullable('estimatedAmount')),
  body('currencyCode')
    .optional()
    .isString()
    .bail()
    .trim()
    .toUpperCase()
    .matches(/^[A-Z]{3}$/)
    .withMessage('La moneda es un código ISO de 3 letras'),
  probabilityRule(body('probability').optional()),
  dateRule(nullable('expectedCloseDate'), 'La fecha estimada de cierre'),
  nullable('ownerUserId').isUUID().withMessage('ownerUserId no es un identificador válido'),
];

const dateQuery = (name) => query(name).optional().isISO8601({ strict: true }).withMessage(`${name} debe ser AAAA-MM-DD`);

const listOpportunitiesRules = [
  ...paginationRules,
  searchRule,
  ...sortRules(['expectedCloseDate', 'createdAt', 'estimatedAmount', 'title', 'closedAt']),
  query('stage').optional().isIn(OPPORTUNITY_STAGES).withMessage(`stage debe ser: ${OPPORTUNITY_STAGES.join(', ')}`),
  query('status').optional().isIn(['open', 'closed']).withMessage('status debe ser open o closed'),
  query('clientId').optional().isUUID().withMessage('clientId no es un identificador válido'),
  query('ownerId').optional().isUUID().withMessage('ownerId no es un identificador válido'),
  dateQuery('expectedFrom'),
  dateQuery('expectedTo'),
  dateQuery('closedFrom'),
  dateQuery('closedTo'),
];

const pipelineRules = [
  query('clientId').optional().isUUID().withMessage('clientId no es un identificador válido'),
  query('ownerId').optional().isUUID().withMessage('ownerId no es un identificador válido'),
  dateQuery('closedFrom'),
  dateQuery('closedTo'),
];

const createOpportunityRules = [
  body('clientId').isUUID().withMessage('Elige el cliente'),
  titleRule(body('title')),
  body('stage')
    .optional()
    .isIn(OPEN_STAGES)
    .withMessage('Una oportunidad nueva empieza en una etapa abierta (new, contacted, proposal, negotiation)'),
  ...commonOptional,
];

const updateOpportunityRules = [
  uuidParam('id'),
  titleRule(body('title').optional()),
  body('stage').not().exists().withMessage('La etapa se cambia con POST /opportunities/:id/stage'),
  body('clientId').not().exists().withMessage('Una oportunidad no cambia de cliente'),
  ...commonOptional,
];

const changeStageRules = [
  uuidParam('id'),
  body('stage').isIn(OPPORTUNITY_STAGES).withMessage(`La etapa debe ser: ${OPPORTUNITY_STAGES.join(', ')}`),
  probabilityRule(body('probability').optional()),
  body('lostReason')
    .optional()
    .isString()
    .bail()
    .trim()
    .isLength({ min: 3, max: 500 })
    .withMessage('El motivo debe tener entre 3 y 500 caracteres'),
  amountRule(body('estimatedAmount').optional()),
  dateRule(body('closedAt').optional(), 'La fecha de cierre'),
];

const opportunityIdRules = [uuidParam('id')];

module.exports = {
  listOpportunitiesRules,
  pipelineRules,
  createOpportunityRules,
  updateOpportunityRules,
  changeStageRules,
  opportunityIdRules,
};
