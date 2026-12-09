'use strict';

/**
 * Reporte de gastos personales: retiros del dueño (Fase 31, tarea 31.3).
 * Exige reports.financial y finance.personal (el detalle es privado).
 *
 * Cuenta los retiros VIGENTES (sin anulados) por su fecha, en moneda base a la
 * tasa de cada retiro, igual que los totales de Finanzas › Gastos. Agrupa por
 * mes (todos los meses del período, también en cero), categoría o cuenta, o
 * muestra cada retiro (detalle). No son gastos del negocio: no cambian la
 * utilidad; sí bajan el saldo y el flujo de caja (reporte de flujo de caja).
 */
const { QueryTypes } = require('sequelize');
const { sequelize } = require('../api/models');
const { addDecimal, compareDecimal, normalizeDecimal } = require('../utils/decimal');
const { monthsBetween } = require('./report-finance.service');

const money = (value) => normalizeDecimal(value ?? '0', 2);
const select = (sql, replacements) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });

function whereOf(filters) {
  const parts = ["w.company_id = :companyId", "w.kind = 'withdrawal'", "w.status = 'confirmed'", 'w.withdrawal_date BETWEEN :dateFrom AND :dateTo'];
  if (filters.categoryId) parts.push('w.category_id = :categoryId');
  if (filters.accountId) parts.push('w.financial_account_id = :accountId');
  return parts.join(' AND ');
}

const GROUPS = {
  month: { expr: "DATE_FORMAT(w.withdrawal_date, '%Y-%m')", label: 'Mes', type: 'month' },
  category: { expr: 'c.name', label: 'Categoría', type: 'text' },
  account: { expr: 'a.name', label: 'Cuenta', type: 'text' },
};

async function run(companyId, filters) {
  const replacements = { companyId, dateFrom: filters.dateFrom, dateTo: filters.dateTo, categoryId: filters.categoryId ?? null, accountId: filters.accountId ?? null };
  const from = `FROM owner_withdrawals w
    LEFT JOIN categories c ON c.id = w.category_id
    JOIN financial_accounts a ON a.id = w.financial_account_id
   WHERE ${whereOf(filters)}`;
  const notes = [
    'Retiros del dueño vigentes (sin los anulados) por su fecha, en moneda base a la tasa de cada retiro. Son los totales de Finanzas › Gastos.',
    'No son gastos del negocio: no cambian la utilidad. Sí bajan el saldo de las cuentas y el flujo de caja (ver el reporte de flujo de caja).',
  ];

  if (filters.groupBy === 'detail') {
    const rows = await select(
      `SELECT w.id, w.withdrawal_date AS date, w.code, w.description, c.name AS category, a.name AS account,
              w.currency_code AS currencyCode, w.amount, w.amount_base AS amountBase
         ${from}
        ORDER BY w.withdrawal_date DESC, w.created_at DESC`,
      replacements
    );
    const shaped = rows.map((r) => ({ ...r, amount: money(r.amount), amountBase: money(r.amountBase) }));
    return {
      columns: [
        { key: 'date', label: 'Fecha', type: 'date' },
        { key: 'code', label: 'Código', type: 'text' },
        { key: 'description', label: 'En qué se gastó', type: 'text' },
        { key: 'category', label: 'Categoría', type: 'text' },
        { key: 'account', label: 'Cuenta', type: 'text' },
        { key: 'amount', label: 'Monto', type: 'money', currencyKey: 'currencyCode' },
        { key: 'amountBase', label: 'En moneda base', type: 'money' },
      ],
      rows: shaped,
      totals: { date: 'Total', count: shaped.length, amountBase: shaped.reduce((acc, r) => addDecimal(acc, r.amountBase), '0.00') },
      notes,
    };
  }

  const group = GROUPS[filters.groupBy];
  const rows = await select(
    `SELECT ${group.expr} AS groupKey, COUNT(*) AS count, SUM(w.amount_base) AS amount
       ${from}
      GROUP BY groupKey`,
    replacements
  );
  const total = rows.reduce((acc, r) => addDecimal(acc, money(r.amount)), '0.00');
  let shaped = rows.map((r) => ({ group: r.groupKey ?? 'Sin categoría', count: Number(r.count), amount: money(r.amount) }));
  if (filters.groupBy === 'month') {
    const byMonth = new Map(shaped.map((r) => [r.group, r]));
    shaped = monthsBetween(filters.dateFrom, filters.dateTo).map((month) => byMonth.get(month) ?? { group: month, count: 0, amount: '0.00' });
  } else {
    shaped.sort((a, b) => compareDecimal(b.amount, a.amount) || a.group.localeCompare(b.group, 'es'));
  }
  // Participación sobre el total (fracción con 4 decimales, como el margen de rentabilidad).
  const share = (amount) => {
    const t = BigInt(total.replace('.', ''));
    if (t === 0n) return null;
    const basis = (BigInt(amount.replace('.', '')) * 10000n + t / 2n) / t;
    return `${basis / 10000n}.${String(basis % 10000n).padStart(4, '0')}`;
  };
  return {
    columns: [
      { key: 'group', label: group.label, type: group.type },
      { key: 'count', label: 'Retiros', type: 'number' },
      { key: 'amount', label: 'Total', type: 'money' },
      { key: 'share', label: 'Participación', type: 'percent' },
    ],
    rows: shaped.map((r) => ({ ...r, share: share(r.amount) })),
    totals: { group: 'Total', count: shaped.reduce((n, r) => n + r.count, 0), amount: total, share: total === '0.00' ? null : '1.0000' },
    notes,
  };
}

const personalExpenses = {
  key: 'personal-expenses',
  title: 'Gastos personales',
  description: 'Lo que el dueño sacó de las cuentas para gastos personales, por mes, categoría o cuenta, o cada retiro.',
  category: 'financial',
  permission: ['reports.financial', 'finance.personal'],
  filters: ['dateFrom', 'dateTo', 'categoryId', 'accountId', 'groupBy'],
  groupBy: {
    default: 'month',
    options: [
      { value: 'month', label: 'Mes' },
      { value: 'category', label: 'Categoría' },
      { value: 'account', label: 'Cuenta' },
      { value: 'detail', label: 'Cada retiro' },
    ],
  },
  run,
};

module.exports = { personalExpenses };
