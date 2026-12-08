'use strict';

/**
 * Cartera por edades (Fase 27, tarea 27.2): cuentas por cobrar y por pagar
 * abiertas HOY, en tramos según los días de vencidas. Permiso:
 * reports.financial. Solo lee.
 *
 * - Abierta = emitida o con abono parcial (las mismas de Finanzas).
 * - Saldo = total − pagado; en moneda base a la tasa de emisión, redondeado
 *   por cuenta (la misma cuenta que el pendiente de /finance/summary).
 * - Tramos por días desde el vencimiento a hoy: al día (no ha vencido),
 *   1–30, 31–60, 61–90 y más de 90.
 * - El corte es hoy: reconstruir el saldo de una fecha pasada exigiría rehacer
 *   aplicaciones y anulaciones de ese día; no se da una cifra aproximada.
 */
const { QueryTypes } = require('sequelize');
const { sequelize } = require('../api/models');
const { addDecimal, compareDecimal, normalizeDecimal } = require('../utils/decimal');

const money = (value) => normalizeDecimal(value ?? '0', 2);

const BUCKETS = [
  { key: 'current', label: 'Al día', test: (days) => days <= 0 },
  { key: 'd1_30', label: '1–30 días', test: (days) => days >= 1 && days <= 30 },
  { key: 'd31_60', label: '31–60 días', test: (days) => days >= 31 && days <= 60 },
  { key: 'd61_90', label: '61–90 días', test: (days) => days >= 61 && days <= 90 },
  { key: 'd90_plus', label: 'Más de 90 días', test: (days) => days > 90 },
];
const bucketOf = (days) => BUCKETS.find((b) => b.test(days));

const SIDES = {
  receivables: { table: 'receivables', partyColumn: 'client_id', partyFilter: 'clientId', partyTable: 'clients', partyLabel: 'Cliente', documentsLabel: 'Cuentas por cobrar' },
  payables: { table: 'payables', partyColumn: 'vendor_id', partyFilter: 'vendorId', partyTable: 'vendors', partyLabel: 'Proveedor', documentsLabel: 'Cuentas por pagar' },
};

/** Cuentas abiertas hoy con sus días de vencidas y su saldo (en su moneda y en moneda base). */
function openDocuments(side, companyId, filters, day) {
  const parts = [`d.company_id = :companyId`, `d.status IN ('issued', 'partially_paid')`];
  if (filters[side.partyFilter]) parts.push(`d.${side.partyColumn} = :partyId`);
  if (filters.projectId) parts.push('d.project_id = :projectId');
  if (filters.categoryId) {
    parts.push('d.category_id IN (SELECT id FROM categories WHERE company_id = :companyId AND (id = :categoryId OR parent_id = :categoryId))');
  }
  return sequelize.query(
    `SELECT d.id, d.code, d.concept, d.issue_date AS issueDate, d.due_date AS dueDate, d.currency_code AS currencyCode,
            d.total - d.amount_paid AS balance, ROUND((d.total - d.amount_paid) * d.exchange_rate, 2) AS balanceBase,
            DATEDIFF(:day, d.due_date) AS daysOverdue, p.id AS partyId, p.name AS partyName
       FROM ${side.table} d JOIN ${side.partyTable} p ON p.id = d.${side.partyColumn}
      WHERE ${parts.join(' AND ')}
      ORDER BY d.due_date ASC, d.code ASC`,
    {
      replacements: { companyId, day, partyId: filters[side.partyFilter] ?? null, projectId: filters.projectId ?? null, categoryId: filters.categoryId ?? null },
      type: QueryTypes.SELECT,
    }
  );
}

const emptyBuckets = () => Object.fromEntries(BUCKETS.map((b) => [b.key, '0.00']));

/** Por tercero: saldo en cada tramo y total (de mayor a menor deuda). */
function byParty(side, documents) {
  const parties = new Map();
  for (const doc of documents) {
    if (!parties.has(doc.partyId)) parties.set(doc.partyId, { id: doc.partyId, group: doc.partyName, documents: 0, ...emptyBuckets(), total: '0.00' });
    const row = parties.get(doc.partyId);
    const bucket = bucketOf(Number(doc.daysOverdue)).key;
    row.documents += 1;
    row[bucket] = addDecimal(row[bucket], money(doc.balanceBase));
    row.total = addDecimal(row.total, money(doc.balanceBase));
  }
  const rows = [...parties.values()].sort((a, b) => compareDecimal(b.total, a.total) || a.group.localeCompare(b.group));
  const totals = { group: 'Total', documents: documents.length, total: '0.00', ...emptyBuckets() };
  for (const row of rows) for (const key of [...BUCKETS.map((b) => b.key), 'total']) totals[key] = addDecimal(totals[key], row[key]);
  return {
    columns: [
      { key: 'group', label: side.partyLabel, type: 'text' },
      { key: 'documents', label: side.documentsLabel, type: 'number' },
      ...BUCKETS.map((b) => ({ key: b.key, label: b.label, type: 'money' })),
      { key: 'total', label: 'Saldo total', type: 'money' },
    ],
    rows,
    totals,
  };
}

/** Detalle: una fila por cuenta, con su tramo. */
function byDocument(side, documents) {
  const rows = documents.map((doc) => {
    const days = Number(doc.daysOverdue);
    return {
      id: doc.id,
      code: doc.code,
      party: doc.partyName,
      concept: doc.concept,
      issueDate: doc.issueDate,
      dueDate: doc.dueDate,
      daysOverdue: Math.max(days, 0),
      bucket: bucketOf(days).label,
      currencyCode: doc.currencyCode,
      balance: money(doc.balance),
      balanceBase: money(doc.balanceBase),
    };
  });
  return {
    columns: [
      { key: 'code', label: 'Código', type: 'text' },
      { key: 'party', label: side.partyLabel, type: 'text' },
      { key: 'concept', label: 'Concepto', type: 'text' },
      { key: 'issueDate', label: 'Emisión', type: 'date' },
      { key: 'dueDate', label: 'Vencimiento', type: 'date' },
      { key: 'daysOverdue', label: 'Días vencida', type: 'number' },
      { key: 'bucket', label: 'Tramo', type: 'text' },
      { key: 'balance', label: 'Saldo', type: 'money', currencyKey: 'currencyCode' },
      { key: 'balanceBase', label: 'Saldo en moneda base', type: 'money' },
    ],
    rows,
    totals: { code: 'Total', documents: rows.length, balanceBase: rows.reduce((acc, r) => addDecimal(acc, r.balanceBase), '0.00') },
  };
}

async function agingReport(sideKey, companyId, filters, { day }) {
  const side = SIDES[sideKey];
  const documents = await openDocuments(side, companyId, filters, day);
  const table = filters.groupBy === 'document' ? byDocument(side, documents) : byParty(side, documents);
  return {
    ...table,
    notes: [
      `Saldos abiertos hoy (${day}): cuentas emitidas o con abono parcial; saldo = total − pagado, en moneda base a la tasa de emisión.`,
      'Tramos por días desde el vencimiento: «Al día» no ha vencido; los demás cuentan los días de vencida.',
    ],
  };
}

const groupBy = (partyValue, partyLabel) => ({
  default: partyValue,
  options: [
    { value: partyValue, label: partyLabel },
    { value: 'document', label: 'Cuenta' },
  ],
});

const receivablesAging = {
  key: 'receivables-aging',
  title: 'Cartera por cobrar por edades',
  description: 'Lo que deben los clientes hoy, por tramos de días de vencido, por cliente o por cuenta.',
  category: 'financial',
  permission: 'reports.financial',
  filters: ['clientId', 'projectId', 'categoryId', 'groupBy'],
  groupBy: groupBy('client', 'Cliente'),
  run: (companyId, filters, ctx) => agingReport('receivables', companyId, filters, ctx),
};

const payablesAging = {
  key: 'payables-aging',
  title: 'Cuentas por pagar por edades',
  description: 'Lo que se debe a proveedores hoy, por tramos de días de vencido, por proveedor o por cuenta.',
  category: 'financial',
  permission: 'reports.financial',
  filters: ['vendorId', 'projectId', 'categoryId', 'groupBy'],
  groupBy: groupBy('vendor', 'Proveedor'),
  run: (companyId, filters, ctx) => agingReport('payables', companyId, filters, ctx),
};

module.exports = { receivablesAging, payablesAging, BUCKETS };
