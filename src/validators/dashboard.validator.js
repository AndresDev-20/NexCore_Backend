'use strict';

/** Validaciones del dashboard (Fase 25). */
const { query } = require('express-validator');

const trendsRules = [
  query('months').optional().isInt({ min: 3, max: 24 }).withMessage('months debe ser un entero entre 3 y 24').toInt(),
];

module.exports = { trendsRules };
