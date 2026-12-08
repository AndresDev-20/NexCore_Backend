'use strict';

/**
 * Información oficial de monedas ISO 4217 a partir de Intl (incluido en Node),
 * sin mantener una lista a mano.
 *
 *   currencyInfo('USD') → { code: 'USD', name: 'Dólar estadounidense', symbol: '$', decimals: 2 }
 *
 * Intl (CLDR) indica 0 decimales para el peso colombiano porque así se suele
 * mostrar, pero ISO 4217 le asigna 2 y la base guarda los importes con 2.
 */
const ISO_CODES = new Set(Intl.supportedValuesOf('currency'));
const DECIMAL_OVERRIDES = { COP: 2 };

const displayNames = new Intl.DisplayNames(['es'], { type: 'currency' });

function capitalize(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function isIsoCurrency(code) {
  return ISO_CODES.has(String(code).toUpperCase());
}

function currencyInfo(rawCode) {
  const code = String(rawCode).toUpperCase();
  if (!ISO_CODES.has(code)) return null;

  const format = new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency: code,
    currencyDisplay: 'narrowSymbol',
  });
  const symbol = format.formatToParts(1).find((part) => part.type === 'currency')?.value ?? code;
  const decimals =
    DECIMAL_OVERRIDES[code] ??
    new Intl.NumberFormat('en-US', { style: 'currency', currency: code }).resolvedOptions()
      .maximumFractionDigits;

  return { code, name: capitalize(displayNames.of(code)), symbol: symbol.slice(0, 8), decimals };
}

/** Catálogo completo para que el frontend ofrezca la lista de monedas. */
function isoCatalog() {
  return [...ISO_CODES].map((code) => currencyInfo(code));
}

module.exports = { currencyInfo, isIsoCurrency, isoCatalog };
