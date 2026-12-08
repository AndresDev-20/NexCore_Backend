'use strict';

/**
 * Dígito de verificación del NIT colombiano (algoritmo de la DIAN, módulo 11).
 *
 *   nitCheckDigit('900123456') → '8'
 *
 * Se multiplica cada dígito, de derecha a izquierda, por los pesos
 * 3, 7, 13, 17, 19, 23, 29, 37, 41, 43, 47, 53, 59, 67, 71; se suma y se toma el
 * residuo de dividir por 11. Si el residuo es 0 o 1, ese es el dígito; si no,
 * el dígito es 11 - residuo.
 */
const WEIGHTS = [3, 7, 13, 17, 19, 23, 29, 37, 41, 43, 47, 53, 59, 67, 71];

function nitCheckDigit(nit) {
  const digits = String(nit).replace(/\D/g, '');
  if (digits.length === 0 || digits.length > WEIGHTS.length) return null;

  const sum = [...digits]
    .reverse()
    .reduce((total, digit, index) => total + Number(digit) * WEIGHTS[index], 0);
  const remainder = sum % 11;
  return String(remainder > 1 ? 11 - remainder : remainder);
}

function isValidNit(nit, checkDigit) {
  return nitCheckDigit(nit) === String(checkDigit);
}

module.exports = { nitCheckDigit, isValidNit };
