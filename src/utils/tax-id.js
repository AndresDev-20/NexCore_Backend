'use strict';

/**
 * Identificación tributaria de terceros (clientes y proveedores).
 *
 * - Tipo y número van juntos.
 * - El dígito de verificación solo aplica al NIT, y con NIT es obligatorio y
 *   debe corresponder (el error indica el dígito correcto).
 */
const AppError = require('./AppError');
const { isValidNit, nitCheckDigit } = require('./nit');

const TAX_ID_TYPES = ['NIT', 'CC', 'CE', 'PASSPORT', 'FOREIGN_TAX_ID', 'OTHER'];

const invalid = (field, message) => AppError.validation([{ field, location: 'body', message }]);

/** Valida { taxIdType, taxId, taxIdDv } ya combinados (lo existente + los cambios). */
function assertTaxId(merged) {
  if (Boolean(merged.taxIdType) !== Boolean(merged.taxId)) {
    throw invalid(merged.taxIdType ? 'taxId' : 'taxIdType', 'Tipo y número de identificación van juntos');
  }
  if (merged.taxIdType !== 'NIT') {
    if (merged.taxIdDv) throw invalid('taxIdDv', 'El dígito de verificación solo aplica al NIT');
    return;
  }
  const expected = nitCheckDigit(merged.taxId);
  if (expected === null) throw invalid('taxId', 'El NIT solo debe tener números (máximo 15)');
  if (!merged.taxIdDv) {
    throw invalid('taxIdDv', `Falta el dígito de verificación (para este NIT es ${expected})`);
  }
  if (!isValidNit(merged.taxId, merged.taxIdDv)) {
    throw invalid('taxIdDv', `El dígito de verificación no corresponde al NIT (debería ser ${expected})`);
  }
}

module.exports = { TAX_ID_TYPES, assertTaxId };
