'use strict';

/**
 * Utilidad en base a lo cobrado y lo pagado (Fase 32, tarea 32.2).
 *
 * Decisión del propietario: la utilidad de Nexoon cuenta lo que el cliente
 * PAGA (cuando lo paga) menos lo que Nexoon PAGA a sus proveedores, sin IVA.
 * Lo facturado y lo causado se siguen mostrando, pero ya no forman la utilidad.
 *
 * Cómo se calcula (moneda base, a la tasa del pago):
 * - Cada aplicación de un pago a una cuenta (con dinero o con retención que no
 *   sea reteIVA) aporta su parte SIN IVA: monto (en la moneda de la cuenta ×
 *   tasa al pago × tasa del pago) × subtotal / (total − reteIVA de la cuenta). Así una cuenta saldada aporta exactamente su subtotal.
 * - Cuenta en la fecha del pago. Si el pago se anuló, su aporte se resta en la
 *   fecha del movimiento compensatorio (las cifras pasadas no cambian).
 * - Lo cobrado de la empresa = el dinero recibido de clientes (también los
 *   saldos a favor sin aplicar) − el IVA de lo aplicado + las retenciones sin
 *   IVA. Lo pagado, igual con los proveedores.
 * - Lo cobrado o pagado de un proyecto, una venta o un servidor: solo lo
 *   aplicado a sus cuentas.
 */
const { QueryTypes } = require('sequelize');
const { sequelize } = require('../api/models');
const { addDecimal, normalizeDecimal } = require('../utils/decimal');

const money = (value) => normalizeDecimal(value ?? '0', 2);
const select = (sql, replacements) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });

const SIDES = {
  income: { table: 'receivables', column: 'receivable_id', party: 'client_id', positive: 'incoming', extra: 'd.project_sale_id, NULL AS server_id' },
  expense: { table: 'payables', column: 'payable_id', party: 'vendor_id', positive: 'outgoing', extra: 'NULL AS project_sale_id, d.server_id' },
};

/**
 * CTE `moves`: una fila por aplicación y por fecha en que cuenta, con
 * `sgn` (+1 / −1), `net` (sin IVA, base) y `gross` (el dinero aplicado, base;
 * 0 en las retenciones). Columnas del documento: project_id, party_id,
 * project_sale_id, server_id, issue_date.
 */
function movesCte(sideKey) {
  const side = SIDES[sideKey];
  return `WITH vat AS (
      SELECT ${side.column} AS doc_id, SUM(amount) AS amount
        FROM payment_allocations
       WHERE company_id = :companyId AND ${side.column} IS NOT NULL AND kind = 'withholding' AND withholding_type = 'vat' AND status = 'active'
       GROUP BY ${side.column}
    ),
    alloc AS (
      SELECT a.kind, p.id AS payment_id, p.payment_date, p.direction,
             d.project_id, d.${side.party} AS party_id, ${side.extra}, d.issue_date,
             COALESCE(ROUND(a.amount * a.exchange_rate * p.exchange_rate * d.subtotal / NULLIF(d.total - COALESCE(v.amount, 0), 0), 2), 0) AS net,
             CASE WHEN a.kind = 'cash' THEN ROUND(a.amount_payment * p.exchange_rate, 2) ELSE 0 END AS gross
        FROM payment_allocations a
        JOIN payments p ON p.id = a.payment_id AND p.kind = 'payment' AND p.status IN ('confirmed', 'void')
        JOIN ${side.table} d ON d.id = a.${side.column}
        LEFT JOIN vat v ON v.doc_id = d.id
       WHERE a.company_id = :companyId
         AND (a.kind = 'cash' OR a.withholding_type IS NULL OR a.withholding_type <> 'vat')
         AND (a.status = 'active' OR p.status = 'void')
    ),
    moves AS (
      SELECT alloc.*, alloc.payment_date AS move_date, CASE WHEN alloc.direction = '${side.positive}' THEN 1 ELSE -1 END AS sgn FROM alloc
      UNION ALL
      SELECT alloc.*, r.payment_date AS move_date, CASE WHEN alloc.direction = '${side.positive}' THEN -1 ELSE 1 END AS sgn
        FROM alloc JOIN payments r ON r.reverses_payment_id = alloc.payment_id AND r.kind = 'reversal'
    )`;
}

const within = (range, column = 'move_date') => (range?.from ? ` AND ${column} BETWEEN :from AND :to` : '');

/**
 * Ajuste de la empresa por mes: lo que hay que sumar al dinero recibido (o
 * pagado) para llegar a la cifra sin IVA: −IVA de lo aplicado + retenciones.
 * Map('AAAA-MM' → decimal).
 */
async function adjustmentsByMonth(companyId, sideKey, range) {
  const rows = await select(
    `${movesCte(sideKey)}
     SELECT DATE_FORMAT(move_date, '%Y-%m') AS month, SUM(sgn * (net - gross)) AS amount
       FROM moves WHERE 1 = 1${within(range)}
      GROUP BY month`,
    { companyId, from: range?.from, to: range?.to }
  );
  return new Map(rows.map((r) => [r.month, money(r.amount)]));
}

/**
 * Lo aplicado sin IVA agrupado por una columna del documento (project_id,
 * project_sale_id, party_id, server_id). Map(clave → decimal). Sin `range`,
 * todo el historial.
 */
async function netBy(companyId, sideKey, column, range = null, { ids = null } = {}) {
  if (Array.isArray(ids) && ids.length === 0) return new Map();
  const rows = await select(
    `${movesCte(sideKey)}
     SELECT ${column} AS keyId, SUM(sgn * net) AS amount
       FROM moves WHERE ${column} IS NOT NULL${within(range)}${ids ? ` AND ${column} IN (:ids)` : ''}
      GROUP BY ${column}`,
    { companyId, from: range?.from, to: range?.to, ids }
  );
  return new Map(rows.map((r) => [r.keyId, money(r.amount)]));
}

/**
 * Parte de cada proyecto en lo PAGADO de las cuentas de servidores, según el
 * reparto vigente en la fecha de emisión de cada cuenta. Map(projectId → decimal).
 */
async function serverShareByProject(companyId, range = null, { projectId = null } = {}) {
  const rows = await select(
    `${movesCte('expense')}
     SELECT sp.project_id AS projectId, SUM(ROUND(m.sgn * m.net * sp.allocation_pct / 100, 2)) AS amount
       FROM moves m
       JOIN server_projects sp ON sp.company_id = :companyId AND sp.server_id = m.server_id
                              AND sp.valid_from <= m.issue_date AND (sp.valid_to IS NULL OR sp.valid_to >= m.issue_date)
      WHERE m.server_id IS NOT NULL${within(range, 'm.move_date')}${projectId ? ' AND sp.project_id = :projectId' : ''}
      GROUP BY sp.project_id`,
    { companyId, from: range?.from, to: range?.to, projectId }
  );
  return new Map(rows.map((r) => [r.projectId, money(r.amount)]));
}

/** Dinero de clientes (o a proveedores) por mes y por tercero, con los compensatorios restando. */
async function cashByMonthAndParty(companyId, sideKey, range) {
  const party = sideKey === 'income' ? 'client_id' : 'vendor_id';
  const positive = SIDES[sideKey].positive;
  return select(
    `SELECT DATE_FORMAT(payment_date, '%Y-%m') AS month, ${party} AS partyId,
            SUM(CASE WHEN direction = '${positive}' THEN amount_base ELSE -amount_base END) AS amount
       FROM payments
      WHERE company_id = :companyId AND status IN ('confirmed', 'void') AND ${party} IS NOT NULL${within(range, 'payment_date')}
      GROUP BY month, partyId`,
    { companyId, from: range?.from, to: range?.to }
  );
}

/**
 * Lo cobrado de cada cliente sin IVA en el período: su dinero (también los
 * saldos a favor) − el IVA de lo aplicado + sus retenciones. Map(clientId → decimal).
 */
async function collectedByClient(companyId, range) {
  const [cash, adjustments] = await Promise.all([
    cashByMonthAndParty(companyId, 'income', range),
    select(
      `${movesCte('income')}
       SELECT party_id AS partyId, SUM(sgn * (net - gross)) AS amount FROM moves WHERE 1 = 1${within(range)} GROUP BY party_id`,
      { companyId, from: range?.from, to: range?.to }
    ),
  ]);
  const map = new Map();
  for (const r of cash) map.set(r.partyId, addDecimal(map.get(r.partyId) ?? '0.00', money(r.amount)));
  for (const r of adjustments) map.set(r.partyId, addDecimal(map.get(r.partyId) ?? '0.00', money(r.amount)));
  return map;
}

module.exports = { adjustmentsByMonth, netBy, serverShareByProject, collectedByClient, movesCte };
