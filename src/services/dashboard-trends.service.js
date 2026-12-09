'use strict';

/**
 * Tendencias del dashboard (Fase 25, tarea 25.3): series para las gráficas.
 * Solo lee; moneda base a la tasa de emisión de cada documento.
 *
 * - cashflow: por mes, facturado, causado, utilidad, recibido, pagado y flujo
 *   neto (los mismos números que /finance/summary).
 * - recurringRevenue: por mes, lo facturado por servicios recurrentes frente al
 *   resto. Es lo realmente facturado (no un MRR reconstruido: no hay historial
 *   de pausas de los servicios).
 * - expensesByCategory: causado del período por categoría.
 * - projectProfitability: rentabilidad acumulada de los proyectos (la misma
 *   cuenta que la ficha del proyecto), los de más movimiento.
 */
const { QueryTypes } = require('sequelize');
const { sequelize } = require('../api/models');
const { addDecimal, compareDecimal, divideDecimal, normalizeDecimal } = require('../utils/decimal');
const financeSummary = require('./finance-summary.service');
const profitability = require('./profitability.service');

const DEFAULT_MONTHS = 12;
const TOP_PROJECTS = 10;
const ISSUED = "('issued', 'partially_paid', 'paid')";

const money = (value) => normalizeDecimal(value ?? '0', 2);
const select = (sql, replacements) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });
const ratio = (part, whole) => (compareDecimal(whole, '0') > 0 ? divideDecimal(part, whole, { resultScale: 4 }) : null);

/** Del 1 del mes de hace (months − 1) meses hasta hoy. */
function rangeOf(day, months) {
  const [y, m] = day.split('-').map(Number);
  const index = y * 12 + (m - 1) - (months - 1);
  const from = `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}-01`;
  return { from, to: day };
}

/** Facturado por mes: de servicios recurrentes frente al resto. */
async function recurringRevenue(companyId, { from, to }, months) {
  const rows = await select(
    `SELECT DATE_FORMAT(issue_date, '%Y-%m') AS month,
            SUM(CASE WHEN recurring_service_id IS NOT NULL THEN ROUND(subtotal * exchange_rate, 2) ELSE 0 END) AS recurring,
            SUM(CASE WHEN recurring_service_id IS NULL THEN ROUND(subtotal * exchange_rate, 2) ELSE 0 END) AS other
       FROM receivables
      WHERE company_id = :companyId AND status IN ${ISSUED} AND issue_date BETWEEN :from AND :to
      GROUP BY month`,
    { companyId, from, to }
  );
  const byMonth = new Map(rows.map((r) => [r.month, r]));
  return months.map((month) => {
    const row = byMonth.get(month);
    const recurring = money(row?.recurring);
    const other = money(row?.other);
    return { month, recurring, other, total: addDecimal(recurring, other) };
  });
}

/** Causado del período por categoría (mayor a menor) y su participación. */
async function expensesByCategory(companyId, { from, to }) {
  const rows = await select(
    `SELECT b.category_id AS categoryId, c.name, SUM(ROUND(b.subtotal * b.exchange_rate, 2)) AS amount, COUNT(*) AS documents
       FROM payables b
       JOIN categories c ON c.id = b.category_id
      WHERE b.company_id = :companyId AND b.status IN ${ISSUED} AND b.issue_date BETWEEN :from AND :to
      GROUP BY b.category_id, c.name`,
    { companyId, from, to }
  );
  const total = rows.reduce((sum, r) => addDecimal(sum, money(r.amount)), '0.00');
  const categories = rows
    .map((r) => ({ categoryId: r.categoryId, name: r.name, documents: Number(r.documents), amount: money(r.amount) }))
    .sort((a, b) => compareDecimal(b.amount, a.amount) || a.name.localeCompare(b.name))
    .map((r) => ({ ...r, share: ratio(r.amount, total) }));
  return { total, categories };
}

/**
 * Rentabilidad acumulada de los proyectos no archivados (las mismas reglas que
 * la ficha del proyecto; cálculo compartido en profitability.service). Devuelve
 * los TOP_PROJECTS con más movimiento (facturado + cobrado + costos) y, sobre todos,
 * cuántos tienen pérdida.
 */
async function projectProfitability(companyId) {
  const rows = (await profitability.projectFigures(companyId))
    .filter((p) => !p.archived)
    .map(({ clientId, clients, archived, ...p }) => p);
  const withActivity = rows.filter(profitability.hasActivity);
  // Movimiento: lo facturado, lo cobrado y los costos (Fase 32).
  const volume = (r) => addDecimal(addDecimal(r.invoiced, r.collected), r.totalCosts);
  const top = [...withActivity].sort((a, b) => compareDecimal(volume(b), volume(a)) || a.code.localeCompare(b.code)).slice(0, TOP_PROJECTS);
  return {
    projects: top.sort((a, b) => compareDecimal(b.margin, a.margin) || a.code.localeCompare(b.code)),
    withActivity: withActivity.length,
    withLoss: withActivity.filter((r) => compareDecimal(r.margin, '0') < 0).length,
  };
}

/**
 * GET /dashboard/trends. canSee(permiso) decide las secciones:
 * dashboard.financial → cashflow, recurringRevenue y expensesByCategory;
 * además projects.financial → projectProfitability.
 */
async function trends(companyId, day, { months = DEFAULT_MONTHS, canSee }) {
  const range = rangeOf(day, months);
  const result = { months, period: range };
  if (!canSee('dashboard.financial')) return result;

  const [summary, expenses, profitability] = await Promise.all([
    financeSummary.summary(companyId, { dateFrom: range.from, dateTo: range.to }, { periodOnly: true }),
    expensesByCategory(companyId, range),
    canSee('projects.financial') ? projectProfitability(companyId) : null,
  ]);
  result.baseCurrency = summary.baseCurrency;
  result.cashflow = summary.months;
  result.recurringRevenue = await recurringRevenue(companyId, range, summary.months.map((m) => m.month));
  result.expensesByCategory = expenses;
  if (profitability) result.projectProfitability = profitability;
  return result;
}

module.exports = { trends, rangeOf, DEFAULT_MONTHS, TOP_PROJECTS };
