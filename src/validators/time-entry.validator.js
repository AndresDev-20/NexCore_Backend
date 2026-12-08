'use strict';

/** Validaciones del registro de horas (Fase 19, tarea 19.3). */
const { body, query } = require('express-validator');
const { paginationRules, uuidParam } = require('./common.validator');

const emptyToNull = (value) => (value === null || (typeof value === 'string' && value.trim() === '') ? null : value);
const nullable = (field) => body(field).optional().customSanitizer(emptyToNull).if((value) => value !== null);
const dateRule = (chain, label) => chain.isISO8601({ strict: true }).withMessage(`${label} debe tener el formato AAAA-MM-DD`).bail().customSanitizer((v) => String(v).slice(0, 10));
const minutesRule = (chain) => chain.isInt({ min: 1, max: 1440 }).withMessage('Los minutos deben ser un entero entre 1 y 1440').toInt();

const editable = [
  nullable('taskId').isUUID().withMessage('taskId no es un identificador válido'),
  nullable('description').isString().withMessage('La descripción debe ser texto').bail().trim().isLength({ max: 1000 }).withMessage('La descripción admite máximo 1000 caracteres'),
  body('billable').optional().isBoolean({ strict: true }).withMessage('billable debe ser true o false').toBoolean(),
];

const createRules = [
  body('projectId').isUUID().withMessage('Elige el proyecto'),
  body('employeeId').optional().isUUID().withMessage('employeeId no es un identificador válido'),
  dateRule(body('workDate').optional(), 'La fecha'),
  minutesRule(body('minutes')),
  ...editable,
];

const updateRules = [
  uuidParam('id'),
  body('projectId').optional().isUUID().withMessage('projectId no es un identificador válido'),
  dateRule(body('workDate').optional(), 'La fecha'),
  minutesRule(body('minutes').optional()),
  ...editable,
];

const filterRules = [
  query('projectId').optional().isUUID().withMessage('projectId no es un identificador válido'),
  query('employeeId').optional().isUUID().withMessage('employeeId no es un identificador válido'),
  dateRule(query('dateFrom').optional(), 'dateFrom'),
  dateRule(query('dateTo').optional(), 'dateTo'),
];

const listRules = [
  ...paginationRules,
  ...filterRules,
  query('taskId').optional().isUUID().withMessage('taskId no es un identificador válido'),
  ...['mine', 'billable'].map((f) => query(f).optional().isBoolean().withMessage(`${f} debe ser true o false`).toBoolean()),
];

const GROUP_BY = ['project', 'employee', 'task', 'month', 'day'];
const summaryRules = [
  ...filterRules,
  query('groupBy').optional().isIn(GROUP_BY).withMessage(`groupBy debe ser: ${GROUP_BY.join(', ')}`),
  query('mine').optional().isBoolean().withMessage('mine debe ser true o false').toBoolean(),
];

module.exports = { listRules, summaryRules, createRules, updateRules, idRules: [uuidParam('id')] };
