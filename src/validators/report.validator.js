'use strict';

/**
 * Validaciones de los reportes (Fase 27). Aquí se valida el FORMATO de cada
 * filtro posible; qué filtros acepta cada reporte (y sus valores de
 * agrupación) lo decide el catálogo en report.service.js.
 */
const { param, query } = require('express-validator');

const date = (field) =>
  query(field).optional().isISO8601({ strict: true }).withMessage(`${field} debe ser una fecha AAAA-MM-DD`).bail().customSanitizer((v) => v.slice(0, 10));

const uuid = (field) => query(field).optional().isUUID().withMessage(`${field} no es un identificador válido`);

const keyParam = param('key').matches(/^[a-z][a-z0-9-]{1,40}$/).withMessage('Reporte no válido');

const filterRules = [
  date('dateFrom'),
  date('dateTo'),
  uuid('clientId'),
  uuid('vendorId'),
  uuid('projectId'),
  uuid('categoryId'),
  uuid('accountId'),
  uuid('employeeId'),
  uuid('userId'),
  query('groupBy').optional().isString().trim().isLength({ max: 20 }).withMessage('groupBy no es válido'),
];

const runRules = [keyParam, ...filterRules];

const exportRules = [
  keyParam,
  query('format').isIn(['xlsx', 'pdf']).withMessage('El formato debe ser xlsx o pdf'),
  ...filterRules,
];

module.exports = { runRules, exportRules, FILTER_FIELDS: ['dateFrom', 'dateTo', 'clientId', 'vendorId', 'projectId', 'categoryId', 'accountId', 'employeeId', 'userId', 'groupBy'] };
