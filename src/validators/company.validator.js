'use strict';

const { body, param, query } = require('express-validator');
const { paginationRules } = require('./common.validator');

const TIME_ZONES = new Set(Intl.supportedValuesOf('timeZone'));
const TAX_ID_TYPES = ['NIT', 'CC', 'CE', 'RUT', 'PASSPORT', 'OTHER'];

/** '' o null → null (para poder borrar un dato opcional). */
const emptyToNull = (value) =>
  value === null || (typeof value === 'string' && value.trim() === '') ? null : value;

/** Campo de texto opcional que también se puede vaciar enviando '' o null. */
function nullableText(field, max, label) {
  return body(field)
    .optional()
    .customSanitizer(emptyToNull)
    .if((value) => value !== null)
    .isString()
    .withMessage(`${label} debe ser texto`)
    .bail()
    .trim()
    .isLength({ max })
    .withMessage(`${label} admite máximo ${max} caracteres`);
}

const updateCompanyRules = [
  body('name')
    .optional()
    .isString()
    .withMessage('El nombre debe ser texto')
    .bail()
    .trim()
    .isLength({ min: 2, max: 120 })
    .withMessage('El nombre debe tener entre 2 y 120 caracteres'),
  nullableText('legalName', 180, 'La razón social'),
  body('taxIdType')
    .optional()
    .customSanitizer(emptyToNull)
    .if((value) => value !== null)
    .isIn(TAX_ID_TYPES)
    .withMessage(`El tipo de identificación debe ser uno de: ${TAX_ID_TYPES.join(', ')}`),
  body('taxId')
    .optional()
    .customSanitizer(emptyToNull)
    .if((value) => value !== null)
    .isString()
    .bail()
    .customSanitizer((value) => value.replace(/[\s.]/g, ''))
    .matches(/^[0-9A-Za-z-]{3,40}$/)
    .withMessage('La identificación solo admite números, letras y guiones (3 a 40)'),
  body('taxIdDv')
    .optional()
    .customSanitizer(emptyToNull)
    .if((value) => value !== null)
    .customSanitizer((value) => String(value))
    .matches(/^\d$/)
    .withMessage('El dígito de verificación es un solo número'),
  body('countryCode')
    .optional()
    .isString()
    .bail()
    .toUpperCase()
    .isISO31661Alpha2()
    .withMessage('El país debe ser un código ISO de 2 letras (p. ej. CO)'),
  nullableText('address', 200, 'La dirección'),
  nullableText('city', 100, 'La ciudad'),
  body('phone')
    .optional()
    .customSanitizer(emptyToNull)
    .if((value) => value !== null)
    .isString()
    .bail()
    .trim()
    .matches(/^[+\d\s()-]{7,30}$/)
    .withMessage('El teléfono solo admite números, espacios, +, ( ) y guiones'),
  body('email')
    .optional()
    .customSanitizer(emptyToNull)
    .if((value) => value !== null)
    .isString()
    .bail()
    .trim()
    .toLowerCase()
    .isEmail()
    .withMessage('El correo no es válido'),
  body('website')
    .optional()
    .customSanitizer(emptyToNull)
    .if((value) => value !== null)
    .isString()
    .bail()
    .trim()
    .isURL({ protocols: ['http', 'https'], require_protocol: true })
    .withMessage('El sitio web debe ser una URL completa (https://...)'),
  body('timezone')
    .optional()
    .isString()
    .bail()
    .custom((value) => TIME_ZONES.has(value))
    .withMessage('Zona horaria no válida (p. ej. America/Bogota)'),
];

const prefixRule = (field) =>
  body(field)
    .optional()
    .isString()
    .bail()
    .trim()
    .toUpperCase()
    .matches(/^[A-Z0-9]{1,8}-?$/)
    .withMessage('El prefijo admite de 1 a 8 letras o números y un guion final opcional (p. ej. PRJ-)');

const updateSettingsRules = [
  body('defaultPaymentTermsDays')
    .optional()
    .isInt({ min: 0, max: 365 })
    .withMessage('El plazo de pago debe estar entre 0 y 365 días')
    .toInt(),
  body('fiscalYearStartMonth')
    .optional()
    .isInt({ min: 1, max: 12 })
    .withMessage('El mes de inicio del año fiscal debe estar entre 1 y 12')
    .toInt(),
  body('licenseGraceDays')
    .optional()
    .isInt({ min: 0, max: 90 })
    .withMessage('Los días de gracia de las licencias deben estar entre 0 y 90')
    .toInt(),
  prefixRule('projectCodePrefix'),
  prefixRule('contractCodePrefix'),
  prefixRule('receivableCodePrefix'),
  prefixRule('payableCodePrefix'),
];

const listAuditLogsRules = [
  ...paginationRules,
  query('entityType').optional().isString().isLength({ max: 60 }),
  query('entityId').optional().isString().isLength({ max: 36 }),
  query('action').optional().isString().isLength({ max: 60 }),
  query('userId').optional().isUUID().withMessage('userId no es un identificador válido'),
  query('from').optional().isISO8601().withMessage('from debe ser una fecha (AAAA-MM-DD)'),
  query('to').optional().isISO8601().withMessage('to debe ser una fecha (AAAA-MM-DD)'),
  // 29.1: varios tipos a la vez (un módulo) y la categoría del evento.
  query('entityTypes')
    .optional()
    .isString()
    .isLength({ max: 600 })
    .customSanitizer((value) => value.split(',').map((t) => t.trim()).filter(Boolean))
    .custom((list) => list.length <= 20 && list.every((t) => /^[a-z_]{2,60}$/.test(t)))
    .withMessage('entityTypes debe ser una lista de tipos separados por coma'),
  query('category').optional().isIn(['security', 'data']).withMessage('category debe ser security o data'),
];

/** GET /audit-logs/history/:entityType/:entityId (29.1). */
const auditHistoryRules = [
  param('entityType').matches(/^[a-z_]{2,60}$/).withMessage('Tipo de registro no válido'),
  param('entityId').isString().isLength({ min: 1, max: 36 }).withMessage('Registro no válido'),
];

module.exports = { updateCompanyRules, updateSettingsRules, listAuditLogsRules, auditHistoryRules, TAX_ID_TYPES };
