'use strict';

/** Validaciones de tareas (Fase 19, tarea 19.1). */
const { body, query } = require('express-validator');
const { paginationRules, searchRule, uuidParam } = require('./common.validator');
const { TASK_PRIORITIES, TASK_STATUSES } = require('../constants/tasks');

const emptyToNull = (value) => (value === null || (typeof value === 'string' && value.trim() === '') ? null : value);
const nullable = (field) => body(field).optional().customSanitizer(emptyToNull).if((value) => value !== null);

const titleRule = (chain) =>
  chain
    .isString()
    .withMessage('El título debe ser texto')
    .bail()
    .trim()
    .customSanitizer((value) => value.replace(/\s+/g, ' '))
    .isLength({ min: 3, max: 200 })
    .withMessage('El título debe tener entre 3 y 200 caracteres');

const editable = [
  nullable('description').isString().withMessage('La descripción debe ser texto').bail().trim().isLength({ max: 5000 }).withMessage('La descripción admite máximo 5000 caracteres'),
  body('priority').optional().isIn(TASK_PRIORITIES).withMessage(`La prioridad debe ser: ${TASK_PRIORITIES.join(', ')}`),
  nullable('assigneeEmployeeId').isUUID().withMessage('assigneeEmployeeId no es un identificador válido'),
  nullable('dueDate').isISO8601({ strict: true }).withMessage('La fecha límite debe tener el formato AAAA-MM-DD').bail().customSanitizer((v) => String(v).slice(0, 10)),
  nullable('estimatedHours')
    .customSanitizer((value) => (typeof value === 'number' ? String(value) : value))
    .isString()
    .bail()
    .trim()
    .matches(/^\d{1,4}(\.\d{1,2})?$/)
    .withMessage('Las horas estimadas deben ser un número con máximo 2 decimales')
    .bail()
    .custom((v) => /[1-9]/.test(v))
    .withMessage('Las horas estimadas deben ser mayores que cero'),
];

const listTasksRules = [
  ...paginationRules,
  searchRule,
  query('projectId').optional().isUUID().withMessage('projectId no es un identificador válido'),
  query('assigneeEmployeeId').optional().isUUID().withMessage('assigneeEmployeeId no es un identificador válido'),
  // ?status=pending,in_progress (uno o varios)
  query('status')
    .optional()
    .customSanitizer((v) => String(v).split(',').map((s) => s.trim()).filter(Boolean))
    .custom((list) => list.every((s) => TASK_STATUSES.includes(s)))
    .withMessage(`El estado debe ser: ${TASK_STATUSES.join(', ')}`),
  query('priority').optional().isIn(TASK_PRIORITIES).withMessage(`La prioridad debe ser: ${TASK_PRIORITIES.join(', ')}`),
  query('dueBefore').optional().isISO8601({ strict: true }).withMessage('dueBefore debe tener el formato AAAA-MM-DD').bail().customSanitizer((v) => String(v).slice(0, 10)),
  // Calendario (20.5): vencen desde esta fecha (con dueBefore, un rango).
  query('dueAfter').optional().isISO8601({ strict: true }).withMessage('dueAfter debe tener el formato AAAA-MM-DD').bail().customSanitizer((v) => String(v).slice(0, 10)),
  ...['mine', 'overdue', 'includeClosed'].map((f) => query(f).optional().isBoolean().withMessage(`${f} debe ser true o false`).toBoolean()),
];

const createTaskRules = [
  body('projectId').isUUID().withMessage('Elige el proyecto'),
  titleRule(body('title')),
  body('status').optional().isIn(TASK_STATUSES).withMessage(`El estado debe ser: ${TASK_STATUSES.join(', ')}`),
  ...editable,
];

const updateTaskRules = [uuidParam('id'), titleRule(body('title').optional()), ...editable];

const moveTaskRules = [
  uuidParam('id'),
  body('status').isIn(TASK_STATUSES).withMessage(`El estado debe ser: ${TASK_STATUSES.join(', ')}`),
  body('index').optional().isInt({ min: 0, max: 10000 }).withMessage('index debe ser un entero desde 0').toInt(),
];

/** Comentarios (19.2): texto de 1 a 5000 caracteres. */
const bodyRule = body('body').isString().withMessage('Escribe el comentario').bail().trim().isLength({ min: 1, max: 5000 }).withMessage('El comentario debe tener entre 1 y 5000 caracteres');
const commentRules = [uuidParam('id'), bodyRule];

module.exports = { listTasksRules, createTaskRules, updateTaskRules, moveTaskRules, commentRules, idRules: [uuidParam('id')] };
