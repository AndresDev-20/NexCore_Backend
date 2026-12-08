'use strict';

const { body, query } = require('express-validator');
const { paginationRules, searchRule, sortRules, uuidParam } = require('./common.validator');
const { CLIENT_TYPES, CLIENT_TAX_ID_TYPES, CLIENT_STATUSES, CLIENT_SOURCES } = require('../constants/clients');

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

const nameRule = (chain) =>
  chain
    .isString()
    .withMessage('El nombre debe ser texto')
    .bail()
    .trim()
    .customSanitizer((value) => value.replace(/\s+/g, ' '))
    .isLength({ min: 2, max: 180 })
    .withMessage('El nombre debe tener entre 2 y 180 caracteres');

const commonOptional = [
  nullableText('tradeName', 120, 'El nombre comercial'),
  nullable('taxIdType').isIn(CLIENT_TAX_ID_TYPES).withMessage(`Tipo de identificación: ${CLIENT_TAX_ID_TYPES.join(', ')}`),
  nullable('taxId')
    .isString()
    .bail()
    .customSanitizer((value) => value.replace(/[\s.]/g, '').toUpperCase())
    .matches(/^[0-9A-Z-]{3,40}$/)
    .withMessage('La identificación solo admite números, letras y guiones (3 a 40)'),
  nullable('taxIdDv')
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
  nullableText('city', 100, 'La ciudad'),
  nullableText('address', 200, 'La dirección'),
  nullable('email').isString().bail().trim().toLowerCase().isEmail().withMessage('El correo no es válido'),
  nullable('phone')
    .isString()
    .bail()
    .trim()
    .matches(/^[+\d\s()-]{7,30}$/)
    .withMessage('El teléfono solo admite números, espacios, +, ( ) y guiones'),
  nullable('website')
    .isString()
    .bail()
    .trim()
    .isURL({ protocols: ['http', 'https'], require_protocol: true })
    .withMessage('El sitio web debe ser una URL completa (https://...)')
    .bail()
    .isLength({ max: 200 })
    .withMessage('El sitio web admite máximo 200 caracteres'),
  body('status').optional().isIn(CLIENT_STATUSES).withMessage(`El estado debe ser: ${CLIENT_STATUSES.join(', ')}`),
  nullable('source').isIn(CLIENT_SOURCES).withMessage(`El origen debe ser: ${CLIENT_SOURCES.join(', ')}`),
  nullable('ownerUserId').isUUID().withMessage('ownerUserId no es un identificador válido'),
  nullableText('notes', 1000, 'Las notas'),
];

const listClientsRules = [
  ...paginationRules,
  searchRule,
  ...sortRules(['name', 'createdAt', 'becameClientAt']),
  query('status').optional().isIn(CLIENT_STATUSES),
  query('type').optional().isIn(CLIENT_TYPES),
  query('source').optional().isIn(CLIENT_SOURCES),
  query('ownerId').optional().isUUID().withMessage('ownerId no es un identificador válido'),
  query('archived').optional().isIn(['false', 'true', 'all']).withMessage('archived debe ser false, true o all'),
];

const createClientRules = [
  body('type').isIn(CLIENT_TYPES).withMessage('El tipo debe ser company (empresa) o person (persona)'),
  nameRule(body('name')),
  ...commonOptional,
];

const updateClientRules = [
  uuidParam('id'),
  body('type').optional().isIn(CLIENT_TYPES).withMessage('El tipo debe ser company (empresa) o person (persona)'),
  nameRule(body('name').optional()),
  ...commonOptional,
];

const clientIdRules = [uuidParam('id')];

module.exports = { listClientsRules, createClientRules, updateClientRules, clientIdRules };
