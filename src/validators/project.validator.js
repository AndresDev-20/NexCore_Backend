'use strict';

const { body, query } = require('express-validator');
const { paginationRules, searchRule, sortRules, uuidParam } = require('./common.validator');
const { PROJECT_CATEGORIES, PROJECT_STATUSES, PROJECT_PRIORITIES, CLOSED_STATUSES } = require('../constants/projects');

const emptyToNull = (value) =>
  value === null || (typeof value === 'string' && value.trim() === '') ? null : value;

/** Campo opcional que se puede vaciar con '' o null. */
const nullable = (field) => body(field).optional().customSanitizer(emptyToNull).if((value) => value !== null);

const dateRule = (field, label) =>
  nullable(field)
    .isISO8601({ strict: true })
    .withMessage(`${label} debe tener el formato AAAA-MM-DD`)
    .bail()
    .customSanitizer((value) => String(value).slice(0, 10));

const urlRule = (field, label) =>
  nullable(field)
    .isString()
    .bail()
    .trim()
    .isURL({ protocols: ['http', 'https'], require_protocol: true })
    .withMessage(`${label} debe ser una URL completa (https://...)`)
    .bail()
    .isLength({ max: 300 })
    .withMessage(`${label} admite máximo 300 caracteres`);

const nameRule = (chain) =>
  chain
    .isString()
    .withMessage('El nombre debe ser texto')
    .bail()
    .trim()
    .customSanitizer((value) => value.replace(/\s+/g, ' '))
    .isLength({ min: 2, max: 160 })
    .withMessage('El nombre debe tener entre 2 y 160 caracteres');

/** Tecnologías: lista de etiquetas únicas (sin distinguir mayúsculas), máximo 20 de 1 a 40 caracteres. */
const technologiesRule = body('technologies')
  .optional({ values: 'null' })
  .isArray({ max: 20 })
  .withMessage('Las tecnologías son una lista de máximo 20 etiquetas')
  .bail()
  .custom((list) => list.every((item) => typeof item === 'string' && item.trim().length >= 1 && item.trim().length <= 40))
  .withMessage('Cada tecnología debe tener entre 1 y 40 caracteres')
  .bail()
  .customSanitizer((list) => {
    const seen = new Set();
    return list
      .map((item) => item.trim().replace(/\s+/g, ' '))
      .filter((item) => {
        const key = item.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  });

const commonOptional = [
  nullable('description').isString().bail().trim().isLength({ max: 2000 }).withMessage('La descripción admite máximo 2000 caracteres'),
  nullable('clientId').isUUID().withMessage('clientId no es un identificador válido'),
  nullable('opportunityId').isUUID().withMessage('opportunityId no es un identificador válido'),
  body('priority').optional().isIn(PROJECT_PRIORITIES).withMessage(`La prioridad debe ser: ${PROJECT_PRIORITIES.join(', ')}`),
  nullable('managerEmployeeId').isUUID().withMessage('managerEmployeeId no es un identificador válido'),
  dateRule('startDate', 'La fecha de inicio'),
  dateRule('estimatedDeliveryDate', 'La entrega estimada'),
  dateRule('actualDeliveryDate', 'La entrega real'),
  technologiesRule,
  urlRule('repositoryUrl', 'El repositorio'),
  urlRule('productionUrl', 'La URL de producción'),
  nullable('developmentPrice')
    .customSanitizer((value) => (typeof value === 'number' ? String(value) : value))
    .isString()
    .withMessage('El precio debe ser un número')
    .bail()
    .trim()
    .matches(/^\d{1,16}(\.\d{1,2})?$/)
    .withMessage('El precio debe ser un número positivo con máximo 2 decimales (use punto decimal)'),
  body('currencyCode').optional().isString().bail().trim().toUpperCase().matches(/^[A-Z]{3}$/).withMessage('La moneda es un código ISO de 3 letras'),
];

const listProjectsRules = [
  ...paginationRules,
  searchRule,
  ...sortRules(['code', 'name', 'createdAt', 'startDate', 'estimatedDeliveryDate']),
  query('status').optional().isIn(PROJECT_STATUSES).withMessage(`status debe ser: ${PROJECT_STATUSES.join(', ')}`),
  query('group').optional().isIn(['active', 'closed']).withMessage('group debe ser active o closed'),
  query('clientId').optional().isUUID().withMessage('clientId no es un identificador válido'),
  query('managerId').optional().isUUID().withMessage('managerId no es un identificador válido'),
  query('priority').optional().isIn(PROJECT_PRIORITIES),
  query('category').optional().isIn(PROJECT_CATEGORIES),
  query('archived').optional().isIn(['false', 'true', 'all']).withMessage('archived debe ser false, true o all'),
];

const createProjectRules = [
  nameRule(body('name')),
  body('category').isIn(PROJECT_CATEGORIES).withMessage(`La categoría debe ser: ${PROJECT_CATEGORIES.join(', ')}`),
  body('status')
    .optional()
    .isIn(PROJECT_STATUSES.filter((s) => !CLOSED_STATUSES.includes(s)))
    .withMessage('Un proyecto no se crea finalizado ni cancelado'),
  ...commonOptional,
];

const updateProjectRules = [
  uuidParam('id'),
  nameRule(body('name').optional()),
  body('category').optional().isIn(PROJECT_CATEGORIES).withMessage(`La categoría debe ser: ${PROJECT_CATEGORIES.join(', ')}`),
  body('status').not().exists().withMessage('El estado se cambia con POST /projects/:id/status'),
  body('code').not().exists().withMessage('El código del proyecto no se modifica'),
  ...commonOptional,
];

const changeStatusRules = [
  uuidParam('id'),
  body('status').isIn(PROJECT_STATUSES).withMessage(`El estado debe ser: ${PROJECT_STATUSES.join(', ')}`),
  nullable('note').isString().bail().trim().isLength({ min: 3, max: 500 }).withMessage('La nota debe tener entre 3 y 500 caracteres'),
];

const projectIdRules = [uuidParam('id')];

module.exports = { listProjectsRules, createProjectRules, updateProjectRules, changeStatusRules, projectIdRules };
