'use strict';

/**
 * Indicadores financieros del dashboard (Fase 25, tarea 25.2). Reutiliza los
 * cálculos de Finanzas, Contratos e Infraestructura; solo lee.
 *
 * Reglas (docs/BUSINESS_RULES.md, Dashboard):
 * - Facturado y causado son subtotales sin IVA, en moneda base a la tasa de
 *   emisión; recibido y pagado son dinero que se movió.
 * - Utilidad = facturado − causado (causación); flujo neto = recibido − pagado.
 * - El mes en curso (del 1 a hoy) se compara con los mismos días del mes anterior.
 * - Saldos en cuentas, MRR y costo fijo de infraestructura se suman en moneda
 *   base con la última tasa vigente; una moneda sin tasa se informa en
 *   `missingRates` y no entra al total (nunca se inventa una tasa).
 */
const { QueryTypes } = require('sequelize');
const { sequelize } = require('../api/models');
const { addDecimal, compareDecimal, divideDecimal, multiplyDecimal, normalizeDecimal, subtractDecimal } = require('../utils/decimal');
const financeSummary = require('./finance-summary.service');
const recurringServices = require('./recurring-service.service');
const infrastructureCosts = require('./infrastructure-costs.service');
const exchangeRates = require('./exchange-rate.service');

const money = (value) => normalizeDecimal(value ?? '0', 2);

/** Último día de un mes 'YYYY-MM'. */
function lastDayOf(month) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** Mes en curso (1 → hoy) y los mismos días del mes anterior (sin pasar de su último día). */
function periods(day) {
  const [y, m] = day.split('-').map(Number);
  const prevMonth = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
  const prevLast = lastDayOf(prevMonth);
  const sameDay = `${prevMonth}-${day.slice(8, 10)}`;
  return {
    current: { from: `${day.slice(0, 7)}-01`, to: day },
    previous: { from: `${prevMonth}-01`, to: sameDay < prevLast ? sameDay : prevLast },
  };
}

/** Margen = utilidad / lo cobrado (4 decimales; Fase 32) o null si no se cobró nada. */
const marginOf = (profit, collected) => (compareDecimal(collected, '0') > 0 ? divideDecimal(profit, collected, { resultScale: 4 }) : null);

/**
 * Convierte montos por moneda a la moneda base con la tasa vigente hoy.
 * rows: [{ currencyCode, [field] }] → { byCurrency (con rate y base), totalBase, missingRates }
 */
async function toBase(companyId, rows, field, day) {
  const byCurrency = [];
  const missingRates = [];
  let totalBase = '0.00';
  for (const row of rows) {
    const item = { currencyCode: row.currencyCode, amount: row[field], rate: null, amountBase: null };
    try {
      const rate = await exchangeRates.getEffectiveRate(companyId, row.currencyCode, day);
      item.rate = rate.rate;
      item.amountBase = rate.isBase ? money(row[field]) : multiplyDecimal(row[field], rate.rate);
      totalBase = addDecimal(totalBase, item.amountBase);
    } catch (error) {
      if (error.code !== 'RATE_NOT_FOUND') throw error;
      missingRates.push(row.currencyCode);
    }
    byCurrency.push(item);
  }
  return { byCurrency, totalBase, missingRates };
}

/** Causado del período (subtotal en moneda base) separado en costos de proyectos y gastos generales. */
async function incurredSplit(companyId, { from, to }) {
  const [row] = await sequelize.query(
    `SELECT SUM(CASE WHEN project_id IS NOT NULL THEN ROUND(subtotal * exchange_rate, 2) ELSE 0 END) AS projects,
            SUM(CASE WHEN project_id IS NULL THEN ROUND(subtotal * exchange_rate, 2) ELSE 0 END) AS general
       FROM payables
      WHERE company_id = :companyId AND status IN ('issued', 'partially_paid', 'paid')
        AND issue_date BETWEEN :from AND :to`,
    { replacements: { companyId, from, to }, type: QueryTypes.SELECT }
  );
  return { projects: money(row?.projects), general: money(row?.general) };
}

const pair = (current, previous) => ({ current, previous });

/**
 * Sección `finance` (dashboard.financial). withInfrastructure: además
 * infrastructure.financial (costo fijo mensual contratado).
 */
async function financeIndicators(companyId, day, { withInfrastructure }) {
  const { current, previous } = periods(day);
  const [now, before, split, infrastructure] = await Promise.all([
    financeSummary.summary(companyId, { dateFrom: current.from, dateTo: current.to }),
    // Del mes anterior solo hacen falta las cifras del período.
    financeSummary.summary(companyId, { dateFrom: previous.from, dateTo: previous.to }, { periodOnly: true }),
    incurredSplit(companyId, current),
    withInfrastructure ? infrastructureCosts.summary(companyId, {}) : null,
  ]);
  const cash = await toBase(companyId, now.accounts.totalsByCurrency, 'balance', day);

  const result = {
    baseCurrency: now.baseCurrency,
    period: current,
    previousPeriod: previous,
    invoiced: pair(now.invoiced.subtotal, before.invoiced.subtotal),
    incurred: pair(now.incurred.subtotal, before.incurred.subtotal),
    // Fase 32: la utilidad es lo cobrado − lo pagado, sin IVA.
    collected: pair(now.collected, before.collected),
    spent: pair(now.spent, before.spent),
    profit: pair(now.profit, before.profit),
    margin: pair(marginOf(now.profit, now.collected), marginOf(before.profit, before.collected)),
    received: pair(now.received, before.received),
    paid: pair(now.paid, before.paid),
    // Retiros del dueño (Fase 31): bajan la caja, no la utilidad.
    withdrawals: pair(now.withdrawals, before.withdrawals),
    // Fase 34: inversión en NexCoffe desde cuentas de NexCore.
    coffeeInvestments: pair(now.coffeeInvestments, before.coffeeInvestments),
    coffeeSales: pair(now.coffeeSales, before.coffeeSales),
    netCashFlow: pair(now.netCashFlow, before.netCashFlow),
    receivables: now.receivables,
    payables: now.payables,
    cash: { date: now.accounts.date, ...cash },
    operatingCosts: { ...split, total: addDecimal(split.projects, split.general) },
  };
  if (infrastructure) {
    const fixed = await toBase(companyId, infrastructure.contractedMonthly, 'total', day);
    result.operatingCosts.infrastructureMonthly = { ...fixed, notEstimated: infrastructure.notEstimated };
  }
  return result;
}

/** Sección `recurring` (dashboard.financial o contracts.read): MRR y ARR de los servicios vigentes. */
async function recurringIndicators(companyId) {
  const revenue = await recurringServices.recurringRevenue(companyId);
  return {
    date: revenue.date,
    baseCurrency: revenue.baseCurrency,
    mrr: revenue.total.mrr,
    arr: revenue.total.arr,
    byCurrency: revenue.byCurrency.map((r) => ({ currencyCode: r.currencyCode, mrr: r.mrr, arr: r.arr, rate: r.rate ?? null, mrrBase: r.mrrBase, services: r.services, contracts: r.contracts })),
    missingRates: revenue.missingRates,
  };
}

module.exports = { financeIndicators, recurringIndicators, periods };
