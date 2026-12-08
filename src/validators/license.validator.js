'use strict';

/** Validaciones de licencias (Fase 23, tarea 23.3). */
const { body, query } = require('express-validator');
const { paginationRules, searchRule, uuidParam } = require('./common.validator');
const { LICENSE_STATUSES, PLAN_CODES } = require('../constants/products');

const emptyToNull = (value) => (value === null || (typeof value === 'string' && value.trim() === '') ? null : value);
const nullable = (field) => body(field).optional().customSanitizer(emptyToNull).if((value) => value !== null);
const dateRule = (chain, label) =>
  chain.isISO8601({ strict: true }).withMessage(`${label} debe tener el formato AAAA-MM-DD`).bail().customSanitizer((v) => String(v).slice(0, 10));
const reasonRule = (chain) =>
  chain.isString().withMessage('Indica el motivo').bail().trim().isLength({ min: 3, max: 500 }).withMessage('El motivo debe tener entre 3 y 500 caracteres');
const planRule = (chain) => chain.isIn(PLAN_CODES).withMessage(`El plan debe ser: ${PLAN_CODES.join(', ')}`);

const listLicensesRules = [
  ...paginationRules,
  searchRule,
  query('status').optional().isIn([...LICENSE_STATUSES, 'all']).withMessage(`El estado debe ser: ${LICENSE_STATUSES.join(', ')} o all`),
  query('productId').optional().isUUID().withMessage('productId no es un identificador válido'),
  query('installationId').optional().isUUID().withMessage('installationId no es un identificador válido'),
  query('clientId').optional().isUUID().withMessage('clientId no es un identificador válido'),
];

const paidFields = [
  dateRule(nullable('startDate'), 'La fecha de inicio'),
  nullable('contractId').isUUID().withMessage('contractId no es un identificador válido'),
];

const activateRules = [
  body('tenantId').isUUID().withMessage('Elige el tenant'),
  nullable('clientId').isUUID().withMessage('clientId no es un identificador válido'),
  body('mode').isIn(['trial', 'paid']).withMessage('El modo debe ser: trial (prueba) o paid (paga)'),
  planRule(body('planCode').if(body('mode').equals('trial'))),
  dateRule(nullable('trialEndsOn'), 'El fin de la prueba'),
  body('priceId').if(body('mode').equals('paid')).isUUID().withMessage('Elige el precio del plan'),
  ...paidFields,
  nullable('notes').isString().bail().trim().isLength({ max: 1000 }).withMessage('Las notas admiten máximo 1000 caracteres'),
];

const subscribeRules = [uuidParam('id'), body('priceId').isUUID().withMessage('Elige el precio del plan'), ...paidFields];
const changePlanRules = [
  uuidParam('id'),
  nullable('priceId').isUUID().withMessage('priceId no es un identificador válido'),
  planRule(nullable('planCode')),
];
const suspendRules = [uuidParam('id'), reasonRule(body('reason'))];
const reactivateRules = [uuidParam('id'), reasonRule(nullable('reason'))];
const cancelRules = [uuidParam('id'), reasonRule(body('reason')), dateRule(nullable('date'), 'La fecha')];
const idRules = [uuidParam('id')];

module.exports = { listLicensesRules, activateRules, subscribeRules, changePlanRules, suspendRules, reactivateRules, cancelRules, idRules };
