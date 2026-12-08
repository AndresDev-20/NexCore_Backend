'use strict';

/** Validaciones del calendario (Fase 21, tarea 21.3). */
const { body, query } = require('express-validator');
const { uuidParam } = require('./common.validator');
const { SOURCES } = require('../services/calendar.service');

const EVENT_TYPES = ['meeting', 'reminder', 'other'];
const VISIBILITIES = ['private', 'company'];

const emptyToNull = (value) => (value === null || (typeof value === 'string' && value.trim() === '') ? null : value);
const nullable = (field) => body(field).optional().customSanitizer(emptyToNull).if((value) => value !== null);
const dateOnly = (chain, label) => chain.isISO8601({ strict: true }).withMessage(`${label} debe tener el formato AAAA-MM-DD`).bail().customSanitizer((v) => String(v).slice(0, 10));
// Instantes con zona explícita (…Z o ±hh:mm): nunca se adivina la hora local.
const instant = (field, label) =>
  nullable(field)
    .matches(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/)
    .withMessage(`${label} debe ser una fecha y hora ISO con zona (p. ej. 2026-11-20T15:00:00Z)`)
    .bail()
    .toDate();

const feedRules = [
  dateOnly(query('from').exists().withMessage('Indica desde qué día').bail(), 'from'),
  dateOnly(query('to').exists().withMessage('Indica hasta qué día').bail(), 'to'),
  query('sources')
    .optional()
    .customSanitizer((v) => String(v).split(',').map((s) => s.trim()).filter(Boolean))
    .custom((list) => list.every((s) => SOURCES.includes(s)))
    .withMessage(`sources admite: ${SOURCES.join(', ')}`),
  query('mine').optional().isBoolean().withMessage('mine debe ser true o false').toBoolean(),
];

const eventFields = [
  nullable('description').isString().bail().trim().isLength({ max: 5000 }).withMessage('La descripción admite máximo 5000 caracteres'),
  body('type').optional().isIn(EVENT_TYPES).withMessage(`El tipo debe ser: ${EVENT_TYPES.join(', ')}`),
  body('visibility').optional().isIn(VISIBILITIES).withMessage(`La visibilidad debe ser: ${VISIBILITIES.join(', ')}`),
  body('allDay').optional().isBoolean({ strict: true }).withMessage('allDay debe ser true o false').toBoolean(),
  dateOnly(nullable('startDate'), 'La fecha de inicio'),
  dateOnly(nullable('endDate'), 'La fecha de fin'),
  instant('startsAt', 'El inicio'),
  instant('endsAt', 'El fin'),
  nullable('location').isString().bail().trim().isLength({ max: 200 }).withMessage('El lugar admite máximo 200 caracteres'),
  nullable('clientId').isUUID().withMessage('clientId no es un identificador válido'),
  nullable('projectId').isUUID().withMessage('projectId no es un identificador válido'),
  body('attendeeUserIds').optional().isArray({ max: 50 }).withMessage('attendeeUserIds debe ser una lista de hasta 50 usuarios'),
  body('attendeeUserIds.*').isUUID().withMessage('Cada invitado debe ser un identificador válido'),
];

const titleRule = (chain) => chain.isString().bail().trim().isLength({ min: 3, max: 200 }).withMessage('El título debe tener entre 3 y 200 caracteres');

const createEventRules = [titleRule(body('title')), ...eventFields];
const updateEventRules = [uuidParam('id'), titleRule(body('title').optional()), ...eventFields];

module.exports = { feedRules, createEventRules, updateEventRules, idRules: [uuidParam('id')] };
