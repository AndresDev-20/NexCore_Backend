'use strict';

/**
 * Validaciones de documentos (Fase 21, tarea 21.1). Los campos llegan como
 * texto de multipart/form-data; el archivo lo revisa el servicio.
 */
const { body, query } = require('express-validator');
const { paginationRules, searchRule, uuidParam } = require('./common.validator');
const { DOCUMENT_CATEGORIES } = require('../constants/documents');

const emptyToNull = (value) => (value === null || (typeof value === 'string' && value.trim() === '') ? null : value);
const nullable = (field) => body(field).optional().customSanitizer(emptyToNull).if((value) => value !== null);

const categoryRule = (chain) => chain.isIn(DOCUMENT_CATEGORIES).withMessage(`La categoría debe ser: ${DOCUMENT_CATEGORIES.join(', ')}`);
const titleRule = (chain) =>
  chain.isString().bail().trim().customSanitizer((v) => v.replace(/\s+/g, ' ')).isLength({ min: 3, max: 200 }).withMessage('El título debe tener entre 3 y 200 caracteres');
const descriptionRule = nullable('description').isString().bail().trim().isLength({ max: 2000 }).withMessage('La descripción admite máximo 2000 caracteres');
const LINK_FIELDS = ['clientId', 'projectId', 'contractId', 'receivableId', 'payableId', 'paymentId', 'taskId'];
/** Al crear: opcionales. Al editar: '' o null quita el vínculo. */
const linkRules = LINK_FIELDS.map((f) => nullable(f).isUUID().withMessage(`${f} no es un identificador válido`));
const noteRule = nullable('note').isString().bail().trim().isLength({ max: 500 }).withMessage('La nota admite máximo 500 caracteres');

const listRules = [
  ...paginationRules,
  searchRule,
  categoryRule(query('category').optional()),
  query('status').optional().isIn(['active', 'archived', 'all']).withMessage('status debe ser: active, archived, all'),
  ...LINK_FIELDS.map((f) => query(f).optional().isUUID().withMessage(`${f} no es un identificador válido`)),
  query('unlinked').optional().isBoolean().withMessage('unlinked debe ser true o false').toBoolean(),
];

/** Conteos (21.5): filtrar por un vínculo. */
const countsRules = LINK_FIELDS.map((f) => query(f).optional().isUUID().withMessage(`${f} no es un identificador válido`));

const createRules = [
  titleRule(body('title').optional({ values: 'falsy' })),
  categoryRule(body('category').exists({ values: 'falsy' }).withMessage('Elige la categoría').bail()),
  descriptionRule,
  noteRule,
  ...linkRules,
];

const versionRules = [uuidParam('id'), noteRule];

const updateRules = [uuidParam('id'), titleRule(body('title').optional()), categoryRule(body('category').optional()), descriptionRule, ...linkRules];

const downloadRules = [
  uuidParam('id'),
  query('version').optional().isInt({ min: 1 }).withMessage('version debe ser un entero desde 1').toInt(),
  query('inline').optional().isBoolean().withMessage('inline debe ser true o false').toBoolean(),
];

module.exports = { countsRules, listRules, createRules, versionRules, updateRules, downloadRules, idRules: [uuidParam('id')] };
