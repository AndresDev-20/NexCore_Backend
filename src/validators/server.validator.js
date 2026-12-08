'use strict';

/** Validaciones de servidores y su prorrateo (Fase 15, tarea 15.1). */
const { body, query } = require('express-validator');
const { paginationRules, searchRule, sortRules, uuidParam } = require('./common.validator');
const { BILLING_CYCLES, SERVER_KINDS, SERVER_STATUSES } = require('../constants/infrastructure');

const emptyToNull = (value) => (value === null || (typeof value === 'string' && value.trim() === '') ? null : value);
const nullable = (field) => body(field).optional().customSanitizer(emptyToNull).if((value) => value !== null);
const toText = (value) => (typeof value === 'number' ? String(value) : value);

const nullableText = (field, max, label) =>
  nullable(field).isString().withMessage(`${label} debe ser texto`).bail().trim().isLength({ max }).withMessage(`${label} admite máximo ${max} caracteres`);

const decimal = (field, label, { max = 10 } = {}) =>
  nullable(field)
    .customSanitizer(toText)
    .isString()
    .withMessage(`${label} debe ser un número`)
    .bail()
    .trim()
    .matches(new RegExp(`^\\d{1,${max}}(\\.\\d{1,2})?$`))
    .withMessage(`${label} debe ser un número positivo con máximo 2 decimales (use punto decimal)`);

const dateField = (field, label) =>
  nullable(field).isISO8601({ strict: true }).withMessage(`${label} debe tener el formato AAAA-MM-DD`).bail().customSanitizer((v) => String(v).slice(0, 10));

/** Se rechaza cualquier campo que parezca una credencial: NexCore no las guarda. */
const noSecrets = ['password', 'rootPassword', 'sshKey', 'privateKey', 'apiKey', 'token', 'secret'].map((field) =>
  body(field).not().exists().withMessage('NexCore no guarda contraseñas, llaves ni tokens: anota solo dónde están (credentialsLocation)')
);

const nameRule = (chain) =>
  chain
    .isString()
    .withMessage('El nombre debe ser texto')
    .bail()
    .trim()
    .customSanitizer((value) => value.replace(/\s+/g, ' '))
    .isLength({ min: 2, max: 100 })
    .withMessage('El nombre debe tener entre 2 y 100 caracteres');

const serverOptional = [
  nullable('vendorId').isUUID().withMessage('vendorId no es un identificador válido'),
  body('status').optional().isIn(SERVER_STATUSES).withMessage(`El estado debe ser: ${SERVER_STATUSES.join(', ')}`),
  nullable('ipAddress').isString().bail().trim().isIP().withMessage('La IP no es válida (IPv4 o IPv6)'),
  nullable('hostname')
    .isString()
    .bail()
    .trim()
    .toLowerCase()
    .matches(/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/)
    .withMessage('El hostname no es válido (p. ej. vps1.nexoon.co)'),
  nullableText('operatingSystem', 100, 'El sistema operativo'),
  nullableText('region', 100, 'La región'),
  nullableText('planName', 100, 'El plan'),
  nullable('cpuCores').isInt({ min: 1, max: 1024 }).withMessage('Los vCPU deben ser un entero entre 1 y 1024').toInt(),
  decimal('ramGb', 'La RAM', { max: 6 }),
  decimal('storageGb', 'El almacenamiento', { max: 8 }),
  decimal('bandwidthTb', 'La transferencia', { max: 6 }),
  decimal('contractPrice', 'El precio', { max: 16 }),
  nullable('currencyCode').isString().bail().trim().toUpperCase().matches(/^[A-Z]{3}$/).withMessage('La moneda es un código ISO de 3 letras'),
  nullable('billingCycle').isIn(BILLING_CYCLES).withMessage(`La periodicidad debe ser: ${BILLING_CYCLES.join(', ')}`),
  dateField('contractedOn', 'La fecha de contratación'),
  dateField('renewsOn', 'La fecha de renovación'),
  body('autoRenew').optional().isBoolean({ strict: true }).withMessage('autoRenew debe ser true o false'),
  nullableText('credentialsLocation', 255, 'Dónde están las credenciales'),
  nullableText('notes', 1000, 'Las notas'),
  dateField('cancelledOn', 'La fecha de cancelación'),
  ...noSecrets,
];

const listServersRules = [
  ...paginationRules,
  searchRule,
  ...sortRules(['name', 'renewsOn', 'createdAt']),
  query('status').optional().isIn(SERVER_STATUSES).withMessage(`El estado debe ser: ${SERVER_STATUSES.join(', ')}`),
  query('kind').optional().isIn(SERVER_KINDS),
  query('vendorId').optional().isUUID().withMessage('vendorId no es un identificador válido'),
  query('projectId').optional().isUUID().withMessage('projectId no es un identificador válido'),
  query('renewsBefore').optional().isISO8601({ strict: true }).withMessage('renewsBefore debe tener el formato AAAA-MM-DD').bail().customSanitizer((v) => String(v).slice(0, 10)),
  query('includeCancelled').optional().isBoolean().withMessage('includeCancelled debe ser true o false').toBoolean(),
];

const createServerRules = [nameRule(body('name')), body('kind').isIn(SERVER_KINDS).withMessage(`El tipo debe ser: ${SERVER_KINDS.join(', ')}`), ...serverOptional];

const updateServerRules = [
  uuidParam('id'),
  nameRule(body('name').optional()),
  body('kind').optional().isIn(SERVER_KINDS).withMessage(`El tipo debe ser: ${SERVER_KINDS.join(', ')}`),
  ...serverOptional,
];

const allocationRules = [
  uuidParam('id'),
  body('effectiveFrom').isISO8601({ strict: true }).withMessage('Indica desde qué fecha rige el reparto (AAAA-MM-DD)').bail().customSanitizer((v) => String(v).slice(0, 10)),
  body('allocations').isArray({ max: 50 }).withMessage('allocations debe ser una lista (máximo 50 proyectos)'),
  body('allocations.*.projectId').isUUID().withMessage('Elige el proyecto'),
  body('allocations.*.allocationPct')
    .customSanitizer(toText)
    .isString()
    .withMessage('El porcentaje debe ser un número')
    .bail()
    .trim()
    .matches(/^\d{1,3}(\.\d{1,2})?$/)
    .withMessage('El porcentaje debe tener máximo 2 decimales (p. ej. 33.33)'),
];

const idRules = [uuidParam('id')];

/** Piezas reutilizadas por dominios y servicios (misma forma de precio, fechas y credenciales). */
const shared = { nullable, nullableText, decimal, dateField, noSecrets };

module.exports = { listServersRules, createServerRules, updateServerRules, allocationRules, idRules, shared };
