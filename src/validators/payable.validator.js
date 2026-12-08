'use strict';

/** Validaciones de cuentas por pagar (Fase 13, tarea 13.3). */
const { documentRules } = require('./finance-document.validator');

module.exports = documentRules('vendorId', 'Elige el proveedor', 'Elige la categoría de gasto', { serverLink: true });
