'use strict';

/**
 * Ayudas de NexCoffe (Fase 35) para la plata que sale (planillas) o entra
 * (ventas) por una cuenta de NexCore. Planillas y ventas van en la moneda base:
 * la cosecha se paga y se vende en pesos.
 */
const { FinancialAccount } = require('../api/models');
const { tenantWhere } = require('../utils/tenant');
const { compareDecimal } = require('../utils/decimal');
const currencyService = require('./currency.service');
const { accountBalance } = require('./finance-summary.service');
const { invalid } = require('./finance-document.helpers');

/** Cuenta activa de la empresa, en moneda base, con saldo inicial a la fecha. */
async function baseAccount(companyId, accountId, date, transaction, { field = 'financialAccountId', what = 'el movimiento' } = {}) {
  if (!accountId) throw invalid(field, 'Elige la cuenta de NexCore');
  const account = await FinancialAccount.findOne({ where: tenantWhere(companyId, { id: accountId }), transaction });
  if (!account) throw invalid(field, 'La cuenta no existe en la empresa');
  if (!account.isActive) throw invalid(field, `La cuenta ${account.name} está desactivada`);
  const { baseCurrency } = await currencyService.getBaseCurrency(companyId, transaction);
  if (account.currencyCode !== baseCurrency) throw invalid(field, `La cuenta ${account.name} está en ${account.currencyCode}: ${what} va en ${baseCurrency}`);
  if (date < account.openingDate) throw invalid(field, `La fecha es anterior al saldo inicial de ${account.name} (${account.openingDate})`);
  return { account, baseCurrency };
}

/** Aviso (no lo impide) si la cuenta queda en negativo a esa fecha. */
async function negativeBalanceWarning(companyId, account, date, transaction) {
  const balance = await accountBalance(companyId, account, date, transaction);
  if (balance === null || compareDecimal(balance, '0') >= 0) return [];
  return [{ code: 'NEGATIVE_BALANCE', message: `La cuenta ${account.name} queda en ${balance} ${account.currencyCode} el ${date}. Si la plata salió de otra fuente, elige ese origen.`, balance }];
}

/** Lunes de la semana de `date` (YYYY-MM-DD). */
function weekStartOf(date) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

function addDays(date, days) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

module.exports = { baseAccount, negativeBalanceWarning, weekStartOf, addDays };
