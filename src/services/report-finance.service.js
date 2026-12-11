'use strict';

/**
 * Reportes financieros (Fase 27, tarea 27.1): ingresos mensuales, gastos
 * mensuales y flujo de caja. Permiso: reports.financial. Solo lee.
 *
 * Mismas reglas que Finanzas (finance-summary.service):
 * - FACTURADO / CAUSADO: cuentas emitidas (sin borradores ni anuladas) por
 *   fecha de emisión, subtotal sin IVA en moneda base a la tasa de emisión.
 * - RECIBIDO / PAGADO: dinero que se movió con clientes / proveedores por
 *   fecha del pago, en moneda base a la tasa del pago; los pagos anulados
 *   cuentan en su fecha y su reverso resta en la fecha de la anulación.
 *   Con filtro de proyecto o categoría, o agrupando por ellos, el dinero no
 *   tiene proyecto ni categoría propios: se toma lo APLICADO a las cuentas que
 *   cumplen el filtro (sin saldos a favor; un pago anulado deja de contar).
 */
const { QueryTypes } = require('sequelize');
const { sequelize, FinancialAccount } = require('../api/models');
const { addDecimal, compareDecimal, normalizeDecimal, subtractDecimal } = require('../utils/decimal');
const { addDays } = require('../utils/dates');
const financeSummary = require('./finance-summary.service');

const ISSUED = "('issued', 'partially_paid', 'paid')";
const MOVING = "('confirmed', 'void')";

const money = (value) => normalizeDecimal(value ?? '0', 2);
const select = (sql, replacements) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });
const sum = (rows, key) => rows.reduce((acc, r) => addDecimal(acc, r[key]), '0.00');

/** Meses 'AAAA-MM' entre dos fechas (incluidos). */
function monthsBetween(from, to) {
  const months = [];
  let [y, m] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    months.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) [y, m] = [y + 1, 1];
  }
  return months;
}

/* ------------------------- ingresos y gastos ------------------------- */

/** Lado de un reporte de documentos: cuentas por cobrar (ingresos) o por pagar (gastos). */
const SIDES = {
  income: {
    table: 'receivables',
    allocationColumn: 'receivable_id',
    partyColumn: 'client_id',
    partyFilter: 'clientId',
    partyTable: 'clients',
    partyLabel: 'Cliente',
    moneyDirection: 'incoming',
    labels: { amount: 'Facturado', total: 'Total facturado', money: 'Recibido', documents: 'Cuentas por cobrar' },
  },
  expenses: {
    table: 'payables',
    allocationColumn: 'payable_id',
    partyColumn: 'vendor_id',
    partyFilter: 'vendorId',
    partyTable: 'vendors',
    partyLabel: 'Proveedor',
    moneyDirection: 'outgoing',
    labels: { amount: 'Causado', total: 'Total causado', money: 'Pagado', documents: 'Cuentas por pagar' },
  },
};

/** Condiciones de filtro sobre una cuenta (alias d): tercero, proyecto y categoría (con sus subcategorías). */
function documentConditions(side, filters) {
  const parts = [];
  if (filters[side.partyFilter]) parts.push(`d.${side.partyColumn} = :partyId`);
  if (filters.projectId) parts.push('d.project_id = :projectId');
  if (filters.categoryId) {
    parts.push('d.category_id IN (SELECT id FROM categories WHERE company_id = :companyId AND (id = :categoryId OR parent_id = :categoryId))');
  }
  return parts;
}

/** Expresión de agrupación sobre la cuenta (d) o, para el mes del dinero, sobre el pago (p). */
function groupExpression(side, groupBy, dateColumn) {
  switch (groupBy) {
    case 'month':
      return `DATE_FORMAT(${dateColumn}, '%Y-%m')`;
    case 'category':
      return 'd.category_id';
    case 'party':
      return `d.${side.partyColumn}`;
    case 'project':
      return 'd.project_id';
    default:
      throw new Error(`Agrupación desconocida: ${groupBy}`);
  }
}

/** Nombres de las filas agrupadas (categoría «Padre › Hija», tercero o «CÓDIGO · Proyecto»). */
async function groupLabels(side, groupBy, companyId, ids) {
  const keys = ids.filter(Boolean);
  if (!keys.length || groupBy === 'month') return new Map();
  const replacements = { companyId, keys };
  if (groupBy === 'category') {
    const rows = await select(
      `SELECT c.id, IF(p.id IS NULL, c.name, CONCAT(p.name, ' › ', c.name)) AS label
         FROM categories c LEFT JOIN categories p ON p.id = c.parent_id
        WHERE c.company_id = :companyId AND c.id IN (:keys)`,
      replacements
    );
    return new Map(rows.map((r) => [r.id, r.label]));
  }
  if (groupBy === 'party') {
    const rows = await select(`SELECT id, name AS label FROM ${side.partyTable} WHERE company_id = :companyId AND id IN (:keys)`, replacements);
    return new Map(rows.map((r) => [r.id, r.label]));
  }
  const rows = await select(`SELECT id, CONCAT(code, ' · ', name) AS label FROM projects WHERE company_id = :companyId AND id IN (:keys)`, replacements);
  return new Map(rows.map((r) => [r.id, r.label]));
}

/**
 * Filas de ingresos o gastos: por cada grupo, cantidad de cuentas emitidas,
 * subtotal, IVA y total (moneda base) y el dinero que se movió en el período.
 */
async function documentReport(sideKey, companyId, filters) {
  const side = SIDES[sideKey];
  const groupBy = filters.groupBy === 'client' || filters.groupBy === 'vendor' ? 'party' : filters.groupBy;
  const replacements = {
    companyId,
    dateFrom: filters.dateFrom,
    dateTo: filters.dateTo,
    partyId: filters[side.partyFilter] ?? null,
    projectId: filters.projectId ?? null,
    categoryId: filters.categoryId ?? null,
  };
  const conditions = documentConditions(side, filters);
  const extra = conditions.length ? ` AND ${conditions.join(' AND ')}` : '';

  // El dinero sale directo de los pagos (igual que Finanzas) salvo que el
  // filtro o la agrupación necesiten saber a qué cuentas se aplicó.
  const fromPayments = !filters.projectId && !filters.categoryId && (groupBy === 'month' || groupBy === 'party');
  const paymentParty = `p.${side.partyColumn}`;
  const sign = `CASE WHEN p.direction = '${side.moneyDirection}' THEN p.amount_base ELSE -p.amount_base END`;

  const [documents, movements] = await Promise.all([
    select(
      `SELECT ${groupExpression(side, groupBy, 'd.issue_date')} AS groupKey,
              COUNT(*) AS documents,
              SUM(ROUND(d.subtotal * d.exchange_rate, 2)) AS amount,
              SUM(ROUND(d.tax_amount * d.exchange_rate, 2)) AS tax,
              SUM(d.total_base) AS total
         FROM ${side.table} d
        WHERE d.company_id = :companyId AND d.status IN ${ISSUED} AND d.issue_date BETWEEN :dateFrom AND :dateTo${extra}
        GROUP BY groupKey`,
      replacements
    ),
    fromPayments
      ? select(
          `SELECT ${groupBy === 'month' ? "DATE_FORMAT(p.payment_date, '%Y-%m')" : paymentParty} AS groupKey, SUM(${sign}) AS money
             FROM payments p
            WHERE p.company_id = :companyId AND p.status IN ${MOVING} AND ${paymentParty} IS NOT NULL
              AND p.payment_date BETWEEN :dateFrom AND :dateTo${replacements.partyId ? ` AND ${paymentParty} = :partyId` : ''}
            GROUP BY groupKey`,
          replacements
        )
      : select(
          `SELECT ${groupExpression(side, groupBy, 'p.payment_date')} AS groupKey, SUM(ROUND(a.amount_payment * p.exchange_rate, 2)) AS money
             FROM payment_allocations a
             JOIN payments p ON p.id = a.payment_id
             JOIN ${side.table} d ON d.id = a.${side.allocationColumn}
            WHERE a.company_id = :companyId AND a.kind = 'cash' AND a.status = 'active' AND p.status = 'confirmed'
              AND p.payment_date BETWEEN :dateFrom AND :dateTo${extra}
            GROUP BY groupKey`,
          replacements
        ),
  ]);

  // Une las dos consultas por grupo; los meses sin movimiento aparecen en cero.
  const byKey = new Map();
  const row = (key) => {
    if (!byKey.has(key)) byKey.set(key, { groupKey: key, documents: 0, amount: '0.00', tax: '0.00', total: '0.00', money: '0.00' });
    return byKey.get(key);
  };
  if (groupBy === 'month') monthsBetween(filters.dateFrom, filters.dateTo).forEach(row);
  for (const d of documents) Object.assign(row(d.groupKey), { documents: Number(d.documents), amount: money(d.amount), tax: money(d.tax), total: money(d.total) });
  for (const m of movements) row(m.groupKey).money = money(m.money);

  const labels = await groupLabels(side, groupBy, companyId, [...byKey.keys()]);
  const emptyLabel = { category: 'Sin categoría', party: `Sin ${side.partyLabel.toLowerCase()}`, project: 'Sin proyecto' }[groupBy];
  let rows = [...byKey.values()].map((r) => ({ ...r, group: groupBy === 'month' ? r.groupKey : labels.get(r.groupKey) ?? emptyLabel }));
  if (groupBy !== 'month') rows = rows.sort((a, b) => compareDecimal(b.total, a.total) || compareDecimal(b.money, a.money) || a.group.localeCompare(b.group));

  const groupColumn = {
    month: { key: 'group', label: 'Mes', type: 'month' },
    category: { key: 'group', label: 'Categoría', type: 'text' },
    party: { key: 'group', label: side.partyLabel, type: 'text' },
    project: { key: 'group', label: 'Proyecto', type: 'text' },
  }[groupBy];

  const notes = [
    `${side.labels.amount}: cuentas emitidas en el período (sin borradores ni anuladas), subtotal sin IVA en moneda base a la tasa de emisión.`,
    fromPayments
      ? `${side.labels.money}: dinero que se movió con ${sideKey === 'income' ? 'clientes' : 'proveedores'} por fecha del pago (los reversos de pagos anulados restan en su fecha). Es la misma cifra del resumen financiero.`
      : `${side.labels.money}: con filtro o agrupación por proyecto o categoría, es lo aplicado en el período a las cuentas que cumplen el filtro (sin saldos a favor; los pagos anulados no cuentan).`,
  ];
  if (sideKey === 'expenses' && (filters.projectId || groupBy === 'project')) {
    notes.push('Los costos de servidores compartidos se registran contra el servidor, no contra el proyecto: aparecen en «Sin proyecto». Su reparto está en el reporte de costos de infraestructura.');
  }

  return {
    columns: [
      groupColumn,
      { key: 'documents', label: side.labels.documents, type: 'number' },
      { key: 'amount', label: `${side.labels.amount} (sin IVA)`, type: 'money' },
      { key: 'tax', label: 'IVA', type: 'money' },
      { key: 'total', label: side.labels.total, type: 'money' },
      { key: 'money', label: side.labels.money, type: 'money' },
    ],
    rows: rows.map(({ groupKey, ...r }) => ({ id: groupKey, ...r })),
    totals: {
      group: 'Total',
      documents: rows.reduce((n, r) => n + r.documents, 0),
      amount: sum(rows, 'amount'),
      tax: sum(rows, 'tax'),
      total: sum(rows, 'total'),
      money: sum(rows, 'money'),
    },
    notes,
  };
}

const income = {
  key: 'income',
  title: 'Ingresos',
  description: 'Lo facturado (sin IVA) y lo recibido de clientes, por mes, categoría, cliente o proyecto.',
  category: 'financial',
  permission: 'reports.financial',
  filters: ['dateFrom', 'dateTo', 'clientId', 'projectId', 'categoryId', 'groupBy'],
  groupBy: {
    default: 'month',
    options: [
      { value: 'month', label: 'Mes' },
      { value: 'category', label: 'Categoría' },
      { value: 'client', label: 'Cliente' },
      { value: 'project', label: 'Proyecto' },
    ],
  },
  run: (companyId, filters) => documentReport('income', companyId, filters),
};

const expenses = {
  key: 'expenses',
  title: 'Gastos',
  description: 'Lo causado (sin IVA) y lo pagado a proveedores, por mes, categoría, proveedor o proyecto.',
  category: 'financial',
  permission: 'reports.financial',
  filters: ['dateFrom', 'dateTo', 'vendorId', 'projectId', 'categoryId', 'groupBy'],
  groupBy: {
    default: 'month',
    options: [
      { value: 'month', label: 'Mes' },
      { value: 'category', label: 'Categoría' },
      { value: 'vendor', label: 'Proveedor' },
      { value: 'project', label: 'Proyecto' },
    ],
  },
  run: (companyId, filters) => documentReport('expenses', companyId, filters),
};

/* ------------------------------ flujo de caja ------------------------------ */

/** Por mes: recibido, pagado, retiros del dueño, flujo neto y acumulado (las cifras del resumen financiero). */
async function cashflowByMonth(companyId, filters) {
  const summary = await financeSummary.summary(companyId, { dateFrom: filters.dateFrom, dateTo: filters.dateTo }, { periodOnly: true });
  let cumulative = '0.00';
  const rows = summary.months.map((m) => {
    cumulative = addDecimal(cumulative, m.netCashFlow);
    return { id: m.month, group: m.month, received: m.received, paid: m.paid, withdrawals: m.withdrawals, coffeeInvestments: m.coffeeInvestments, coffeeSales: m.coffeeSales, netCashFlow: m.netCashFlow, cumulative };
  });
  return {
    columns: [
      { key: 'group', label: 'Mes', type: 'month' },
      { key: 'received', label: 'Recibido de clientes', type: 'money' },
      { key: 'paid', label: 'Pagado a proveedores', type: 'money' },
      { key: 'withdrawals', label: 'Retiros del dueño', type: 'money' },
      { key: 'coffeeInvestments', label: 'Salidas a NexCoffe', type: 'money' },
      { key: 'coffeeSales', label: 'Ventas de café NexCoffe', type: 'money' },
      { key: 'netCashFlow', label: 'Flujo neto', type: 'money' },
      { key: 'cumulative', label: 'Flujo acumulado', type: 'money' },
    ],
    rows,
    totals: { group: 'Total', received: summary.received, paid: summary.paid, withdrawals: summary.withdrawals, coffeeInvestments: summary.coffeeInvestments, coffeeSales: summary.coffeeSales, netCashFlow: summary.netCashFlow, cumulative: summary.netCashFlow },
    notes: [
      'Dinero que entró de clientes y salió a proveedores, por fecha del pago, en moneda base a la tasa de cada pago. Los retiros del dueño (gastos personales) y lo que sale hacia NexCoffe desde cuentas de NexCore (inversiones, gastos y pagos a recolectores) también son salidas de caja, pero no gastos del negocio; las ventas de café que entran a esas cuentas son entradas de caja, pero no ingresos del negocio. Los traslados entre cuentas propias no son flujo.',
      'El flujo no es la utilidad: una factura emitida no es dinero recibido.',
    ],
  };
}

/** Por cuenta: saldo inicial, entradas, salidas y saldo final, en la moneda de cada cuenta. */
async function cashflowByAccount(companyId, filters) {
  const before = addDays(filters.dateFrom, -1);
  const replacements = { companyId, dateFrom: filters.dateFrom, dateTo: filters.dateTo };
  const [accounts, openingNet, closingNet, movements] = await Promise.all([
    FinancialAccount.findAll({ where: { companyId }, order: [['isActive', 'DESC'], ['name', 'ASC']] }),
    financeSummary.netMovementsUntil(companyId, before),
    financeSummary.netMovementsUntil(companyId, filters.dateTo),
    select(
      `SELECT account_id AS accountId,
              SUM(CASE WHEN delta > 0 THEN delta ELSE 0 END) AS inflows,
              SUM(CASE WHEN delta < 0 THEN -delta ELSE 0 END) AS outflows
         FROM (
           SELECT financial_account_id AS account_id, CASE WHEN direction = 'incoming' THEN amount ELSE -amount END AS delta
             FROM payments WHERE company_id = :companyId AND status IN ${MOVING} AND payment_date BETWEEN :dateFrom AND :dateTo
           UNION ALL
           SELECT to_account_id, amount_to FROM account_transfers WHERE company_id = :companyId AND transfer_date BETWEEN :dateFrom AND :dateTo
           UNION ALL
           SELECT from_account_id, -amount_from FROM account_transfers WHERE company_id = :companyId AND transfer_date BETWEEN :dateFrom AND :dateTo
           UNION ALL
           SELECT financial_account_id, CASE WHEN kind = 'withdrawal' THEN -amount ELSE amount END FROM owner_withdrawals
            WHERE company_id = :companyId AND withdrawal_date BETWEEN :dateFrom AND :dateTo
           UNION ALL
           SELECT financial_account_id, CASE WHEN kind = 'investment' THEN -amount ELSE amount END FROM coffee_investments
            WHERE company_id = :companyId AND financial_account_id IS NOT NULL AND investment_date BETWEEN :dateFrom AND :dateTo
           UNION ALL
           SELECT financial_account_id, CASE WHEN kind = 'payroll' THEN -amount ELSE amount END FROM coffee_payrolls
            WHERE company_id = :companyId AND financial_account_id IS NOT NULL AND pay_date BETWEEN :dateFrom AND :dateTo
           UNION ALL
           SELECT financial_account_id, CASE WHEN kind = 'sale' THEN amount ELSE -amount END FROM coffee_sales
            WHERE company_id = :companyId AND financial_account_id IS NOT NULL AND sale_date BETWEEN :dateFrom AND :dateTo
         ) m
        GROUP BY account_id`,
      replacements
    ),
  ]);
  const flows = new Map(movements.map((m) => [m.accountId, m]));

  const rows = accounts
    .filter((a) => a.openingDate <= filters.dateTo)
    .map((a) => {
      const flow = flows.get(a.id);
      // Una cuenta abierta dentro del período empieza con su saldo inicial.
      const opening = a.openingDate < filters.dateFrom ? addDecimal(a.openingBalance, openingNet.get(a.id) ?? '0') : money(a.openingBalance);
      const closing = addDecimal(a.openingBalance, closingNet.get(a.id) ?? '0');
      return {
        id: a.id,
        group: a.name,
        currencyCode: a.currencyCode,
        isActive: a.isActive,
        opening,
        inflows: money(flow?.inflows),
        outflows: money(flow?.outflows),
        net: subtractDecimal(closing, opening),
        closing,
      };
    })
    .filter((r) => r.isActive || r.inflows !== '0.00' || r.outflows !== '0.00' || r.closing !== '0.00');

  const currencies = [...new Set(rows.map((r) => r.currencyCode))];
  const notes = [
    'Saldos y movimientos en la moneda de cada cuenta. Incluye los traslados entre cuentas propias (mueven el saldo de cada cuenta, aunque no son flujo con terceros).',
  ];
  let totals = null;
  if (currencies.length === 1) {
    totals = { group: 'Total', currencyCode: currencies[0], opening: sum(rows, 'opening'), inflows: sum(rows, 'inflows'), outflows: sum(rows, 'outflows'), net: sum(rows, 'net'), closing: sum(rows, 'closing') };
  } else if (currencies.length > 1) {
    notes.push(`Las cuentas están en ${currencies.join(', ')}: no se suman monedas distintas, por eso no hay fila de total.`);
  }

  return {
    columns: [
      { key: 'group', label: 'Cuenta', type: 'text' },
      { key: 'currencyCode', label: 'Moneda', type: 'text' },
      { key: 'opening', label: 'Saldo inicial', type: 'money', currencyKey: 'currencyCode' },
      { key: 'inflows', label: 'Entradas', type: 'money', currencyKey: 'currencyCode' },
      { key: 'outflows', label: 'Salidas', type: 'money', currencyKey: 'currencyCode' },
      { key: 'net', label: 'Variación', type: 'money', currencyKey: 'currencyCode' },
      { key: 'closing', label: 'Saldo final', type: 'money', currencyKey: 'currencyCode' },
    ],
    rows: rows.map(({ isActive, ...r }) => r),
    totals,
    notes,
  };
}

const cashflow = {
  key: 'cashflow',
  title: 'Flujo de caja',
  description: 'Entradas y salidas reales de dinero por mes, o saldos y movimientos de cada cuenta.',
  category: 'financial',
  permission: 'reports.financial',
  filters: ['dateFrom', 'dateTo', 'groupBy'],
  groupBy: {
    default: 'month',
    options: [
      { value: 'month', label: 'Mes' },
      { value: 'account', label: 'Cuenta' },
    ],
  },
  run: (companyId, filters) => (filters.groupBy === 'account' ? cashflowByAccount(companyId, filters) : cashflowByMonth(companyId, filters)),
};

module.exports = { income, expenses, cashflow, monthsBetween };
