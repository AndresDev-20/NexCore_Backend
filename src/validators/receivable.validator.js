'use strict';

/** Validaciones de cuentas por cobrar (Fase 13, tarea 13.2). */
const { documentRules } = require('./finance-document.validator');

module.exports = documentRules('clientId', 'Elige el cliente', 'Elige la categoría de ingreso', { recurringLink: true });
