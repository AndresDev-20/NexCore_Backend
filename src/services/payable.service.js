'use strict';

/**
 * Cuentas por pagar (Fase 13, tarea 13.3): lo que Nexoon le debe a sus
 * proveedores. El ciclo (borrador → emitida → anulada) está en
 * finance-document.service.js. Propio de las cuentas por pagar:
 * - Tercero: proveedor activo (no archivado). Categoría de GASTO.
 * - Proyecto opcional (de cualquier cliente o interno): así se registran los
 *   COSTOS DEL PROYECTO.
 * - O servidor opcional (excluyente con el proyecto, tarea 15.3): costo
 *   compartido que se prorratea entre los proyectos del servidor.
 * - externalInvoiceNumber = número de la factura del proveedor; la base impide
 *   registrar la misma factura dos veces para el mismo proveedor (salvo que la
 *   anterior esté anulada).
 * - Código CXP-0001 (prefijo de Preferencias).
 */
const AppError = require('../utils/AppError');
const { Payable, Vendor } = require('../api/models');
const { PAYABLE_SEQUENCE } = require('../constants/finance');
const { createDocumentService } = require('./finance-document.service');

module.exports = createDocumentService({
  Model: Payable,
  entity: 'payable',
  label: 'Cuenta por pagar',
  partyField: 'vendorId',
  partyAs: 'vendor',
  PartyModel: Vendor,
  partyLabel: 'El proveedor',
  partyAttributes: ['id', 'name', 'archivedAt'],
  categoryType: 'expense',
  sequence: PAYABLE_SEQUENCE,
  prefixSetting: 'payableCodePrefix',
  defaultPrefix: 'CXP-',
  serverLink: true,
  duplicateError: () =>
    AppError.conflict('Esa factura de este proveedor ya está registrada', [
      { field: 'externalInvoiceNumber', message: 'Factura ya registrada' },
    ]),
});
