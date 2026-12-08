'use strict';

/**
 * Formato de las celdas de un reporte para leer (PDF) y para hojas de cálculo
 * (Excel). Los importes llegan como texto decimal: Intl los formatea desde el
 * texto, sin pasar por Number.
 */
const LOCALE = 'es-CO';

const moneyFormat = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const numberFormat = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 2 });
const percentFormat = new Intl.NumberFormat(LOCALE, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 });
const monthFormat = new Intl.DateTimeFormat(LOCALE, { month: 'short', year: 'numeric', timeZone: 'UTC' });
const dateFormat = new Intl.DateTimeFormat(LOCALE, { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });

const isEmpty = (value) => value === null || value === undefined || value === '';

/** 'AAAA-MM' → 'nov 2026'. */
function monthText(value) {
  const [y, m] = String(value).split('-').map(Number);
  return monthFormat.format(new Date(Date.UTC(y, m - 1, 1))).replace('.', '').replace(' de ', ' ');
}

/** 'AAAA-MM-DD' → '29/11/2026'. */
function dateText(value) {
  const [y, m, d] = String(value).slice(0, 10).split('-').map(Number);
  return dateFormat.format(new Date(Date.UTC(y, m - 1, d)));
}

/** Moneda de una celda de importe: la de la fila (currencyKey) o la base. */
const currencyOf = (column, row, baseCurrency) => (column.currencyKey ? row?.[column.currencyKey] : baseCurrency) || baseCurrency;

/** Texto de una celda para leer (PDF). */
function cellText(column, row, baseCurrency) {
  const value = row?.[column.key];
  if (isEmpty(value)) return '';
  switch (column.type) {
    case 'money':
      return `${currencyOf(column, row, baseCurrency)} ${moneyFormat.format(value)}`;
    case 'number':
      return numberFormat.format(value);
    case 'percent':
      return percentFormat.format(value);
    case 'month':
      return /^\d{4}-\d{2}$/.test(value) ? monthText(value) : String(value);
    case 'date':
      return /^\d{4}-\d{2}-\d{2}/.test(value) ? dateText(value) : String(value);
    default:
      return String(value);
  }
}

/** ¿Columna que se alinea a la derecha? */
const isNumeric = (column) => ['money', 'number', 'percent'].includes(column.type);

module.exports = { cellText, currencyOf, monthText, dateText, isNumeric, isEmpty };
