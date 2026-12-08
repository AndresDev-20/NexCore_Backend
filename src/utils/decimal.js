'use strict';

/**
 * Utilidades para importes y tasas DECIMAL guardados como texto.
 * Nunca se convierten a número de JavaScript (perdería precisión): las
 * operaciones se hacen con BigInt sobre unidades enteras (p. ej. centavos).
 *
 *   addDecimal('0.10', '0.20')              → '0.30'   (con Number sería 0.30000000000000004)
 *   multiplyDecimal('4500.00', '4012.5')    → '18056250.00'
 */

/** normalizeDecimal('4000.5', 6) → '4000.500000'; normalizeDecimal('007.1', 2) → '7.10' */
function normalizeDecimal(value, scale) {
  const text = String(value).trim();
  const negative = text.startsWith('-');
  const [rawInteger, rawFraction = ''] = text.replace(/^[-+]/, '').split('.');
  const integer = rawInteger.replace(/^0+(?=\d)/, '') || '0';
  const fraction = rawFraction.padEnd(scale, '0').slice(0, scale);
  const result = scale > 0 ? `${integer}.${fraction}` : integer;
  return negative && /[1-9]/.test(result) ? `-${result}` : result;
}

/** ¿Representan el mismo valor? sameDecimal('4000.5', '4000.500000', 6) → true */
function sameDecimal(a, b, scale) {
  return normalizeDecimal(a, scale) === normalizeDecimal(b, scale);
}

/** '12.34' con escala 2 → 1234n (trunca decimales sobrantes; valida el formato). */
function toUnits(value, scale = 2) {
  const text = String(value ?? '0').trim();
  if (!/^-?\d+(\.\d+)?$/.test(text)) throw new Error(`Importe inválido: "${value}"`);
  const normalized = normalizeDecimal(text, scale);
  const negative = normalized.startsWith('-');
  const digits = normalized.replace('-', '').replace('.', '');
  const units = BigInt(digits);
  return negative ? -units : units;
}

/** 1234n con escala 2 → '12.34' */
function fromUnits(units, scale = 2) {
  const negative = units < 0n;
  const digits = (negative ? -units : units).toString().padStart(scale + 1, '0');
  const integer = digits.slice(0, digits.length - scale);
  const fraction = scale > 0 ? `.${digits.slice(-scale)}` : '';
  return `${negative && units !== 0n ? '-' : ''}${integer}${fraction}`;
}

function addDecimal(a, b, scale = 2) {
  return fromUnits(toUnits(a, scale) + toUnits(b, scale), scale);
}

function subtractDecimal(a, b, scale = 2) {
  return fromUnits(toUnits(a, scale) - toUnits(b, scale), scale);
}

/** -1, 0 o 1 */
function compareDecimal(a, b, scale = 2) {
  const diff = toUnits(a, scale) - toUnits(b, scale);
  return diff === 0n ? 0 : diff < 0n ? -1 : 1;
}

/** División entera de BigInt redondeando la mitad hacia afuera del cero. */
function divideRounded(numerator, denominator) {
  const negative = (numerator < 0n) !== (denominator < 0n);
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  let quotient = n / d;
  if ((n % d) * 2n >= d) quotient += 1n;
  return negative ? -quotient : quotient;
}

/**
 * a × b redondeado a `resultScale` decimales (mitad hacia afuera del cero).
 * Para convertir monedas: multiplyDecimal(total, tasa) con tasa de 6 decimales.
 */
function multiplyDecimal(a, b, { aScale = 2, bScale = 6, resultScale = 2 } = {}) {
  const product = toUnits(a, aScale) * toUnits(b, bScale);
  const shift = aScale + bScale - resultScale;
  return fromUnits(shift >= 0 ? divideRounded(product, 10n ** BigInt(shift)) : product * 10n ** BigInt(-shift), resultScale);
}

/**
 * a ÷ b redondeado a `resultScale` decimales (mitad hacia afuera del cero).
 * Para la tasa implícita de un traslado: divideDecimal(montoDestino, montoOrigen).
 */
function divideDecimal(a, b, { aScale = 2, bScale = 2, resultScale = 6 } = {}) {
  const denominator = toUnits(b, bScale);
  if (denominator === 0n) throw new RangeError('División por cero');
  // a/b con resultScale decimales = a_units * 10^(bScale + resultScale - aScale) / b_units
  const shift = bScale + resultScale - aScale;
  const numerator = toUnits(a, aScale) * (shift >= 0 ? 10n ** BigInt(shift) : 1n);
  const divisor = shift >= 0 ? denominator : denominator * 10n ** BigInt(-shift);
  return fromUnits(divideRounded(numerator, divisor), resultScale);
}

module.exports = {
  divideDecimal,
  normalizeDecimal,
  sameDecimal,
  toUnits,
  fromUnits,
  addDecimal,
  subtractDecimal,
  compareDecimal,
  multiplyDecimal,
};
