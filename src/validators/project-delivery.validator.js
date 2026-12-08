'use strict';

/** Validaciones de entregas (hitos) y versiones de proyectos. */
const { body } = require('express-validator');
const { uuidParam } = require('./common.validator');
const { MILESTONE_STATUSES, VERSION_ENVIRONMENTS } = require('../constants/projects');

const emptyToNull = (value) =>
  value === null || (typeof value === 'string' && value.trim() === '') ? null : value;

const nullableText = (field, max, label) =>
  body(field)
    .optional()
    .customSanitizer(emptyToNull)
    .if((value) => value !== null)
    .isString()
    .withMessage(`${label} debe ser texto`)
    .bail()
    .trim()
    .isLength({ max })
    .withMessage(`${label} admite máximo ${max} caracteres`);

const dateRule = (chain, label) =>
  chain
    .isISO8601({ strict: true })
    .withMessage(`${label} debe tener el formato AAAA-MM-DD`)
    .bail()
    .customSanitizer((value) => String(value).slice(0, 10));

const titleRule = (chain) =>
  chain
    .isString()
    .withMessage('El título debe ser texto')
    .bail()
    .trim()
    .customSanitizer((value) => value.replace(/\s+/g, ' '))
    .isLength({ min: 3, max: 160 })
    .withMessage('El título debe tener entre 3 y 160 caracteres');

/** 1.2.0, v1.2, 2.0.0-beta.1, 1.0.0+build.5 */
const versionRule = (chain) =>
  chain
    .isString()
    .withMessage('La versión debe ser texto')
    .bail()
    .trim()
    .matches(/^v?\d+(\.\d+){0,3}([-+][0-9A-Za-z.-]+)?$/)
    .withMessage('La versión debe tener un formato como 1.2.0, v1.2 o 2.0.0-beta.1')
    .bail()
    .isLength({ max: 40 })
    .withMessage('La versión admite máximo 40 caracteres');

/* Entregas */

const createMilestoneRules = [
  uuidParam('id'),
  titleRule(body('title')),
  nullableText('description', 1000, 'La descripción'),
  dateRule(body('dueDate'), 'La fecha estimada'),
];

const updateMilestoneRules = [
  uuidParam('id'),
  titleRule(body('title').optional()),
  nullableText('description', 1000, 'La descripción'),
  dateRule(body('dueDate').optional(), 'La fecha estimada'),
  body('status').not().exists().withMessage('El estado se cambia con POST /project-milestones/:id/status'),
];

const milestoneStatusRules = [
  uuidParam('id'),
  body('status').isIn(MILESTONE_STATUSES).withMessage(`El estado debe ser: ${MILESTONE_STATUSES.join(', ')}`),
  dateRule(body('deliveredAt').optional(), 'La fecha de entrega'),
];

/* Versiones */

const createVersionRules = [
  uuidParam('id'),
  versionRule(body('version')),
  body('environment').optional().isIn(VERSION_ENVIRONMENTS).withMessage(`El ambiente debe ser: ${VERSION_ENVIRONMENTS.join(', ')}`),
  dateRule(body('releasedAt').optional(), 'La fecha de publicación'),
  nullableText('notes', 2000, 'Las notas'),
];

const updateVersionRules = [
  uuidParam('id'),
  versionRule(body('version').optional()),
  body('environment').optional().isIn(VERSION_ENVIRONMENTS).withMessage(`El ambiente debe ser: ${VERSION_ENVIRONMENTS.join(', ')}`),
  dateRule(body('releasedAt').optional(), 'La fecha de publicación'),
  nullableText('notes', 2000, 'Las notas'),
];

const projectIdRules = [uuidParam('id')];

module.exports = {
  createMilestoneRules,
  updateMilestoneRules,
  milestoneStatusRules,
  createVersionRules,
  updateVersionRules,
  projectIdRules,
};
