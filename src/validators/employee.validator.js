'use strict';

const { body, query } = require('express-validator');
const { paginationRules, searchRule, sortRules, uuidParam } = require('./common.validator');

const DOCUMENT_TYPES = ['CC', 'CE', 'NIT', 'PASSPORT', 'OTHER'];
const EMPLOYMENT_TYPES = ['employee', 'contractor', 'freelance'];

const emptyToNull = (value) =>
  value === null || (typeof value === 'string' && value.trim() === '') ? null : value;

/** Campo opcional que se puede vaciar con '' o null. */
const nullable = (field) => body(field).optional().customSanitizer(emptyToNull).if((value) => value !== null);

const textRule = (chain, max, label) =>
  chain
    .isString()
    .withMessage(`${label} debe ser texto`)
    .bail()
    .trim()
    .customSanitizer((value) => value.replace(/\s+/g, ' '))
    .isLength({ min: 2, max })
    .withMessage(`${label} debe tener entre 2 y ${max} caracteres`);

const dateRule = (chain, label) =>
  chain
    .isISO8601({ strict: true })
    .withMessage(`${label} debe tener el formato AAAA-MM-DD`)
    .bail()
    .customSanitizer((value) => String(value).slice(0, 10));

/** Costo por hora: texto decimal positivo con máximo 2 decimales (nunca número de JS). */
const hourlyCostRule = nullable('hourlyCost')
  .customSanitizer((value) => (typeof value === 'number' ? String(value) : value))
  .isString()
  .withMessage('El costo por hora debe ser un número')
  .bail()
  .trim()
  .matches(/^\d{1,16}(\.\d{1,2})?$/)
  .withMessage('El costo por hora debe ser un número positivo con máximo 2 decimales (use punto decimal)');

const commonOptional = [
  nullable('documentType').isIn(DOCUMENT_TYPES).withMessage(`Tipo de documento: ${DOCUMENT_TYPES.join(', ')}`),
  nullable('documentNumber')
    .isString()
    .bail()
    .customSanitizer((value) => value.replace(/[\s.]/g, ''))
    .matches(/^[0-9A-Za-z-]{3,40}$/)
    .withMessage('El documento solo admite números, letras y guiones (3 a 40)'),
  dateRule(nullable('endDate'), 'La fecha de retiro'),
  nullable('email').isString().bail().trim().toLowerCase().isEmail().withMessage('El correo no es válido'),
  nullable('phone')
    .isString()
    .bail()
    .trim()
    .matches(/^[+\d\s()-]{7,30}$/)
    .withMessage('El teléfono solo admite números, espacios, +, ( ) y guiones'),
  hourlyCostRule,
  nullable('notes').isString().bail().trim().isLength({ max: 500 }).withMessage('Las notas admiten máximo 500 caracteres'),
  nullable('userId').isUUID().withMessage('userId no es un identificador válido'),
  body('status').optional().isIn(['active', 'inactive']).withMessage('El estado debe ser active o inactive'),
];

const listEmployeesRules = [
  ...paginationRules,
  searchRule,
  ...sortRules(['fullName', 'hireDate', 'position']),
  query('status').optional().isIn(['active', 'inactive']),
  query('employmentType').optional().isIn(EMPLOYMENT_TYPES),
];

const createEmployeeRules = [
  textRule(body('fullName'), 120, 'El nombre'),
  textRule(body('position'), 100, 'El cargo'),
  body('employmentType').isIn(EMPLOYMENT_TYPES).withMessage('Vinculación: employee, contractor o freelance'),
  dateRule(body('hireDate'), 'La fecha de ingreso'),
  ...commonOptional,
];

const updateEmployeeRules = [
  uuidParam('id'),
  textRule(body('fullName').optional(), 120, 'El nombre'),
  textRule(body('position').optional(), 100, 'El cargo'),
  body('employmentType').optional().isIn(EMPLOYMENT_TYPES).withMessage('Vinculación: employee, contractor o freelance'),
  dateRule(body('hireDate').optional(), 'La fecha de ingreso'),
  ...commonOptional,
];

const employeeIdRules = [uuidParam('id')];

module.exports = { listEmployeesRules, createEmployeeRules, updateEmployeeRules, employeeIdRules };
