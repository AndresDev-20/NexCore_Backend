'use strict';

/**
 * Reglas comunes de los documentos financieros (cuentas por cobrar y por pagar).
 * Todos los importes son texto decimal y se operan con utils/decimal (BigInt).
 */
const AppError = require('../utils/AppError');
const { CompanySetting } = require('../api/models');
const { addDays, todayIn } = require('../utils/dates');
const { addDecimal, compareDecimal, multiplyDecimal, normalizeDecimal, subtractDecimal } = require('../utils/decimal');
const { OPEN_DOCUMENT_STATUSES } = require('../constants/finance');
const currencyService = require('./currency.service');
const exchangeRateService = require('./exchange-rate.service');

const invalid = (field, message) => AppError.validation([{ field, location: 'body', message }]);

/** subtotal + IVA = total (el total lo calcula el servidor, nunca el cliente). */
function computeTotals({ subtotal, taxAmount }) {
  const sub = normalizeDecimal(subtotal ?? '0', 2);
  const tax = normalizeDecimal(taxAmount ?? '0', 2);
  const total = addDecimal(sub, tax);
  if (compareDecimal(total, '0') <= 0) throw invalid('subtotal', 'El total debe ser mayor que cero');
  return { subtotal: sub, taxAmount: tax, total };
}

/** Vencimiento por defecto: fecha de emisión + plazo de pago de Preferencias. */
async function defaultDueDate(companyId, issueDate, transaction) {
  const settings = await CompanySetting.findOne({ where: { companyId }, transaction });
  return addDays(issueDate, settings?.defaultPaymentTermsDays ?? 30);
}

async function today(companyId, transaction) {
  const { timezone } = await currencyService.getBaseCurrency(companyId, transaction);
  return todayIn(timezone);
}

/**
 * Tasa a la moneda base para la fecha del documento y el total convertido.
 * - Moneda base → 1.
 * - Si se envía `manualRate`, se usa esa (queda guardada).
 * - Si no, la vigente registrada en Monedas; si no hay, 422 pidiendo la tasa
 *   (nunca se inventa).
 */
async function resolveRate(companyId, { currencyCode, date, total, manualRate }) {
  const { baseCurrency } = await currencyService.getBaseCurrency(companyId);
  if (currencyCode === baseCurrency) {
    if (manualRate && compareDecimal(manualRate, '1', 6) !== 0) {
      throw invalid('exchangeRate', `El documento está en la moneda base (${baseCurrency}): la tasa es 1`);
    }
    return { exchangeRate: '1.000000', totalBase: normalizeDecimal(total, 2), rateSource: 'base' };
  }
  let rate = manualRate;
  let rateSource = 'manual';
  if (!rate) {
    try {
      rate = (await exchangeRateService.getEffectiveRate(companyId, currencyCode, date)).rate;
      rateSource = 'registered';
    } catch (error) {
      if (error.code !== 'RATE_NOT_FOUND') throw error;
      throw invalid(
        'exchangeRate',
        `No hay una tasa de ${currencyCode} registrada en o antes del ${date}: regístrala en Monedas o escríbela aquí`
      );
    }
  }
  return {
    exchangeRate: normalizeDecimal(rate, 6),
    totalBase: multiplyDecimal(total, rate),
    rateSource,
  };
}

/** Datos calculados que viajan en la respuesta (saldo y vencimiento). */
function derived(document, currentDay) {
  const balance = subtractDecimal(document.total, document.amountPaid);
  const open = OPEN_DOCUMENT_STATUSES.includes(document.status);
  const isOverdue = open && document.dueDate < currentDay;
  return {
    balance,
    isOverdue,
    daysOverdue: isOverdue ? Math.round((Date.parse(currentDay) - Date.parse(document.dueDate)) / 86_400_000) : 0,
  };
}

module.exports = { computeTotals, defaultDueDate, today, resolveRate, derived, invalid };
