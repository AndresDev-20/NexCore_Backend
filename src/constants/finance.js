'use strict';

/** Valores permitidos del módulo Finanzas (los usan modelos, validadores y servicios). */

const VENDOR_STATUSES = ['active', 'inactive'];

/** Tipos de cuenta financiera: dónde está el dinero. */
const ACCOUNT_TYPES = ['bank', 'cash', 'digital_wallet', 'other'];

/**
 * Ciclo de los documentos (cuentas por cobrar y por pagar):
 * draft → issued → partially_paid → paid, o void (anulado).
 */
const DOCUMENT_STATUSES = ['draft', 'issued', 'partially_paid', 'paid', 'void'];

/** Con saldo pendiente (pueden recibir pagos y vencerse). */
const OPEN_DOCUMENT_STATUSES = ['issued', 'partially_paid'];

/** Causados: cuentan como ingreso o gasto del período (sin borradores ni anulados). */
const INCURRED_DOCUMENT_STATUSES = ['issued', 'partially_paid', 'paid'];

/** Nombres de los consecutivos en company_sequences. */
const RECEIVABLE_SEQUENCE = 'receivable';
const PAYABLE_SEQUENCE = 'payable';

/**
 * Pagos (13.4): dinero que entra (recibo, de un cliente) o sale (egreso, a un
 * proveedor) de una cuenta financiera. draft → confirmed, o void (anulado con
 * un movimiento compensatorio `reversal` en la fecha de la anulación).
 */
const PAYMENT_DIRECTIONS = ['incoming', 'outgoing'];
const PAYMENT_KINDS = ['payment', 'reversal'];
const PAYMENT_STATUSES = ['draft', 'confirmed', 'void'];

/** Aplicación de un pago a un documento: con dinero o retención (sin dinero). */
const ALLOCATION_KINDS = ['cash', 'withholding'];
/** Retención en la fuente, reteIVA, reteICA u otra. */
const WITHHOLDING_TYPES = ['income_tax', 'vat', 'ica', 'other'];
const ALLOCATION_STATUSES = ['active', 'void'];

/** Consecutivos y prefijos: recibo de caja (RC) y comprobante de egreso (CE). */
const PAYMENT_SEQUENCES = { incoming: 'payment_incoming', outgoing: 'payment_outgoing' };
const PAYMENT_PREFIXES = { incoming: 'RC-', outgoing: 'CE-' };

module.exports = {
  PAYMENT_DIRECTIONS,
  PAYMENT_KINDS,
  PAYMENT_STATUSES,
  ALLOCATION_KINDS,
  WITHHOLDING_TYPES,
  ALLOCATION_STATUSES,
  PAYMENT_SEQUENCES,
  PAYMENT_PREFIXES,
  VENDOR_STATUSES,
  ACCOUNT_TYPES,
  DOCUMENT_STATUSES,
  OPEN_DOCUMENT_STATUSES,
  INCURRED_DOCUMENT_STATUSES,
  RECEIVABLE_SEQUENCE,
  PAYABLE_SEQUENCE,
};
