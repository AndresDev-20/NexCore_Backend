'use strict';

/** Validaciones de proveedores y cuentas financieras (Fase 13, tarea 13.1). */
const { body, query } = require('express-validator');
const { paginationRules, searchRule, sortRules, uuidParam } = require('./common.validator');
const { TAX_ID_TYPES } = require('../utils/tax-id');
const { ACCOUNT_TYPES, VENDOR_STATUSES } = require('../constants/finance');

const emptyToNull = (value) =>
  value === null || (typeof value === 'string' && value.trim() === '') ? null : value;

/** Campo opcional que se puede vaciar con '' o null. */
const nullable = (field) => body(field).optional().customSanitizer(emptyToNull).if((value) => value !== null);

const nullableText = (field, max, label) =>
  nullable(field)
    .isString()
    .withMessage(`${label} debe ser texto`)
    .bail()
    .trim()
    .isLength({ max })
    .withMessage(`${label} admite máximo ${max} caracteres`);

const nameRule = (chain, max) =>
  chain
    .isString()
    .withMessage('El nombre debe ser texto')
    .bail()
    .trim()
    .customSanitizer((value) => value.replace(/\s+/g, ' '))
    .isLength({ min: 2, max })
    .withMessage(`El nombre debe tener entre 2 y ${max} caracteres`);

/* Proveedores */

const vendorOptional = [
  nullableText('tradeName', 120, 'El nombre comercial'),
  nullable('taxIdType').isIn(TAX_ID_TYPES).withMessage(`Tipo de identificación: ${TAX_ID_TYPES.join(', ')}`),
  nullable('taxId')
    .isString()
    .bail()
    .customSanitizer((value) => value.replace(/[\s.]/g, '').toUpperCase())
    .matches(/^[0-9A-Z-]{3,40}$/)
    .withMessage('La identificación solo admite números, letras y guiones (3 a 40)'),
  nullable('taxIdDv').customSanitizer((value) => String(value)).matches(/^\d$/).withMessage('El dígito de verificación es un solo número'),
  body('countryCode').optional().isString().bail().toUpperCase().isISO31661Alpha2().withMessage('El país debe ser un código ISO de 2 letras (p. ej. CO)'),
  nullableText('city', 100, 'La ciudad'),
  nullable('email').isString().bail().trim().toLowerCase().isEmail().withMessage('El correo no es válido'),
  nullable('phone').isString().bail().trim().matches(/^[+\d\s()-]{7,30}$/).withMessage('El teléfono solo admite números, espacios, +, ( ) y guiones'),
  nullable('website')
    .isString()
    .bail()
    .trim()
    .isURL({ protocols: ['http', 'https'], require_protocol: true })
    .withMessage('El sitio web debe ser una URL completa (https://...)'),
  nullable('defaultCategoryId').isUUID().withMessage('defaultCategoryId no es un identificador válido'),
  body('status').optional().isIn(VENDOR_STATUSES).withMessage('El estado debe ser active o inactive'),
  nullableText('notes', 1000, 'Las notas'),
];

const listVendorsRules = [
  ...paginationRules,
  searchRule,
  ...sortRules(['name', 'createdAt']),
  query('status').optional().isIn(VENDOR_STATUSES),
  query('archived').optional().isIn(['false', 'true', 'all']).withMessage('archived debe ser false, true o all'),
];

const createVendorRules = [nameRule(body('name'), 180), ...vendorOptional];
const updateVendorRules = [uuidParam('id'), nameRule(body('name').optional(), 180), ...vendorOptional];

/* Cuentas financieras */

const accountOptional = [
  nullableText('bankName', 100, 'El banco'),
  nullable('accountLast4')
    .customSanitizer((value) => String(value).trim())
    .matches(/^\d{4}$/)
    .withMessage('Escribe solo los últimos 4 dígitos de la cuenta (nunca el número completo)'),
  body('openingBalance')
    .optional()
    .customSanitizer((value) => (typeof value === 'number' ? String(value) : value))
    .isString()
    .withMessage('El saldo inicial debe ser un número')
    .bail()
    .trim()
    .matches(/^-?\d{1,16}(\.\d{1,2})?$/)
    .withMessage('El saldo inicial debe ser un número con máximo 2 decimales (use punto decimal)'),
  body('openingDate')
    .optional()
    .isISO8601({ strict: true })
    .withMessage('La fecha del saldo inicial debe tener el formato AAAA-MM-DD')
    .bail()
    .customSanitizer((value) => String(value).slice(0, 10)),
  body('currencyCode').optional().isString().bail().trim().toUpperCase().matches(/^[A-Z]{3}$/).withMessage('La moneda es un código ISO de 3 letras'),
  nullableText('notes', 500, 'Las notas'),
];

const listAccountsRules = [query('includeInactive').optional().isBoolean().withMessage('includeInactive debe ser true o false').toBoolean()];

const createAccountRules = [
  nameRule(body('name'), 100),
  body('type').isIn(ACCOUNT_TYPES).withMessage(`El tipo debe ser: ${ACCOUNT_TYPES.join(', ')}`),
  ...accountOptional,
];

const updateAccountRules = [
  uuidParam('id'),
  nameRule(body('name').optional(), 100),
  body('type').optional().isIn(ACCOUNT_TYPES).withMessage(`El tipo debe ser: ${ACCOUNT_TYPES.join(', ')}`),
  body('isActive').optional().isBoolean({ strict: true }).withMessage('isActive debe ser true o false'),
  ...accountOptional,
];

const idRules = [uuidParam('id')];

module.exports = {
  listVendorsRules,
  createVendorRules,
  updateVendorRules,
  listAccountsRules,
  createAccountRules,
  updateAccountRules,
  idRules,
};
