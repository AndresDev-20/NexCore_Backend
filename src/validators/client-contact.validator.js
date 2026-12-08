'use strict';

const { body } = require('express-validator');
const { uuidParam } = require('./common.validator');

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

const fullNameRule = (chain) =>
  chain
    .isString()
    .withMessage('El nombre debe ser texto')
    .bail()
    .trim()
    .customSanitizer((value) => value.replace(/\s+/g, ' '))
    .isLength({ min: 2, max: 120 })
    .withMessage('El nombre debe tener entre 2 y 120 caracteres');

const commonOptional = [
  nullableText('jobTitle', 100, 'El cargo'),
  nullable('email').isString().bail().trim().toLowerCase().isEmail().withMessage('El correo no es válido'),
  nullable('phone')
    .isString()
    .bail()
    .trim()
    .matches(/^[+\d\s()-]{7,30}$/)
    .withMessage('El teléfono solo admite números, espacios, +, ( ) y guiones'),
  body('isPrimary').optional().isBoolean({ strict: true }).withMessage('isPrimary debe ser true o false'),
  nullableText('notes', 500, 'Las notas'),
];

const clientContactsRules = [uuidParam('clientId')];

const createContactRules = [uuidParam('clientId'), fullNameRule(body('fullName')), ...commonOptional];

const updateContactRules = [uuidParam('id'), fullNameRule(body('fullName').optional()), ...commonOptional];

const contactIdRules = [uuidParam('id')];

module.exports = { clientContactsRules, createContactRules, updateContactRules, contactIdRules };
