'use strict';

/**
 * Reportes (Fase 27): catálogo, filtros y formato común. Solo lee.
 *
 * Cada reporte del catálogo declara:
 *   key, title, description, category ('financial' | 'operational'),
 *   permission (reports.financial o reports.read; o una lista, todos requeridos),
 *   filters (los que acepta),
 *   groupBy ({ options, default }) y run(companyId, filters, ctx).
 *
 * run() devuelve una TABLA COMÚN que usan la API y, desde la 27.5, los
 * archivos de Excel y PDF (no hay un segundo cálculo):
 *   { columns: [{ key, label, type, currencyKey? }], rows, totals, notes }
 *   type: 'text' | 'date' | 'month' | 'number' | 'money' | 'percent'
 *   Los importes son texto decimal; un 'money' sin currencyKey está en la
 *   moneda base (baseCurrency de la respuesta).
 */
const AppError = require('../utils/AppError');
const currencyService = require('./currency.service');
const { today } = require('./finance-document.helpers');
const financeReports = require('./report-finance.service');
const agingReports = require('./report-aging.service');
const profitReports = require('./report-profitability.service');
const { productivity } = require('./report-productivity.service');
const { auditLog } = require('./report-audit.service');
const { personalExpenses } = require('./report-personal.service');

/** El período máximo de un reporte (como el resumen financiero). */
const MAX_DAYS = 731;

const REPORTS = [
  financeReports.income,
  financeReports.expenses,
  financeReports.cashflow,
  personalExpenses,
  agingReports.receivablesAging,
  agingReports.payablesAging,
  profitReports.projectProfitability,
  profitReports.clientProfitability,
  profitReports.infrastructureCostsReport,
  profitReports.recurringServices,
  productivity,
  auditLog,
];
const BY_KEY = new Map(REPORTS.map((r) => [r.key, r]));

const can = (access, key) => Boolean(access.isSuperadmin || access.permissionSet?.has(key));
/** El permiso de un reporte puede ser uno o varios (todos requeridos). */
const canOpen = (access, report) => [report.permission].flat().every((key) => can(access, key));

/** Lo que el usuario ve de cada reporte en el catálogo. */
function describe(report) {
  return {
    key: report.key,
    title: report.title,
    description: report.description,
    category: report.category,
    filters: report.filters,
    groupBy: report.groupBy ?? null,
  };
}

/** GET /reports: los reportes que el usuario puede abrir. */
function list(access) {
  return REPORTS.filter((r) => canOpen(access, r)).map(describe);
}

/** Del 1 del mes de hace 11 meses hasta hoy (12 meses con el actual). */
function defaultFrom(day) {
  const [y, m] = day.split('-').map(Number);
  const index = y * 12 + (m - 1) - 11;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}-01`;
}

/**
 * Filtros del reporte: rechaza los que no acepta (en vez de ignorarlos en
 * silencio) y completa el período y la agrupación por defecto.
 */
function normalizeFilters(report, raw, day) {
  const errors = [];
  for (const [field, value] of Object.entries(raw)) {
    if (value === undefined || field === 'key') continue;
    if (!report.filters.includes(field)) errors.push({ field, location: 'query', message: `El reporte no admite el filtro ${field}` });
  }
  const filters = { ...raw };
  delete filters.key;
  if (report.filters.includes('dateTo')) filters.dateTo = raw.dateTo ?? day;
  if (report.filters.includes('dateFrom')) filters.dateFrom = raw.dateFrom ?? defaultFrom(filters.dateTo ?? day);
  if (filters.dateFrom && filters.dateTo) {
    if (filters.dateFrom > filters.dateTo) errors.push({ field: 'dateFrom', location: 'query', message: 'La fecha inicial no puede ser posterior a la final' });
    else if ((Date.parse(filters.dateTo) - Date.parse(filters.dateFrom)) / 86_400_000 > MAX_DAYS) {
      errors.push({ field: 'dateFrom', location: 'query', message: 'El período máximo es de dos años' });
    }
  }
  if (report.groupBy) {
    filters.groupBy = raw.groupBy ?? report.groupBy.default;
    if (!report.groupBy.options.some((o) => o.value === filters.groupBy)) {
      errors.push({ field: 'groupBy', location: 'query', message: `groupBy debe ser uno de: ${report.groupBy.options.map((o) => o.value).join(', ')}` });
    }
  }
  if (errors.length) throw AppError.validation(errors);
  return filters;
}

/** GET /reports/:key: el reporte con sus filtros ya completados. */
async function run(companyId, key, rawFilters, access) {
  const report = BY_KEY.get(key);
  if (!report) throw AppError.notFound('Reporte no encontrado');
  if (!canOpen(access, report)) throw AppError.forbidden('No tienes permiso para ver este reporte');

  const [{ baseCurrency, timezone }, day] = await Promise.all([currencyService.getBaseCurrency(companyId), today(companyId)]);
  const filters = normalizeFilters(report, rawFilters, day);
  const table = await report.run(companyId, filters, { access, day, baseCurrency, timezone, can: (k) => can(access, k) });
  return {
    ...describe(report),
    generatedAt: new Date().toISOString(),
    baseCurrency,
    appliedFilters: filters,
    columns: table.columns,
    rows: table.rows,
    totals: table.totals ?? null,
    notes: table.notes ?? [],
  };
}

module.exports = { list, run, normalizeFilters, defaultFrom, MAX_DAYS, REPORTS };
