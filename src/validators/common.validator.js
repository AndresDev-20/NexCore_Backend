'use strict';

/**
 * Reglas de validación reutilizables por todos los recursos.
 * Los validadores de cada recurso (clients.validator.js, etc.) las combinan
 * con sus propias reglas.
 */
const { param, query } = require('express-validator');
const { PAGINATION } = require('../utils/pagination');

/** ?page=1&limit=20 — enteros, con valores por defecto y tope máximo. */
const paginationRules = [
  query('page')
    .optional()
    .isInt({ min: 1 })
    .withMessage('page debe ser un entero mayor o igual a 1')
    .toInt(),
  query('limit')
    .optional()
    .isInt({ min: 1, max: PAGINATION.MAX_LIMIT })
    .withMessage(`limit debe ser un entero entre 1 y ${PAGINATION.MAX_LIMIT}`)
    .toInt(),
];

/** ?search=texto — texto libre recortado, máximo 100 caracteres. */
const searchRule = query('search')
  .optional()
  .isString()
  .trim()
  .isLength({ max: 100 })
  .withMessage('search no puede superar 100 caracteres');

/**
 * ?sort=campo&order=asc|desc — solo permite campos de una lista blanca para
 * que nadie pueda ordenar por columnas internas o inyectar SQL.
 */
function sortRules(allowedFields) {
  return [
    query('sort')
      .optional()
      .isIn(allowedFields)
      .withMessage(`sort debe ser uno de: ${allowedFields.join(', ')}`),
    query('order')
      .optional()
      .toLowerCase()
      .isIn(['asc', 'desc'])
      .withMessage('order debe ser asc o desc'),
  ];
}

/** :id en la URL debe ser un UUID válido (evita consultas inútiles a la base). */
function uuidParam(name = 'id') {
  return param(name).isUUID().withMessage(`${name} no es un identificador válido`);
}

module.exports = { paginationRules, searchRule, sortRules, uuidParam };
