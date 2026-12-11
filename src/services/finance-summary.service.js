'use strict';

/**
 * Saldos de cuentas, movimientos y resumen financiero (Fase 13, tarea 13.5).
 *
 * Conceptos (no se mezclan):
 * - SALDO de una cuenta a una fecha = saldo inicial + entradas − salidas
 *   ± traslados, hasta esa fecha. Los pagos y traslados anulados siguen
 *   contando en su fecha y su movimiento compensatorio cuenta en la fecha de
 *   la anulación: el saldo de una fecha pasada nunca cambia.
 * - FACTURADO / CAUSADO: cuentas por cobrar / por pagar emitidas en el período
 *   (por fecha de emisión, sin anuladas), en moneda base a la tasa de emisión.
 *   La UTILIDAD es facturado − causado sobre los SUBTOTALES (el IVA no es
 *   ingreso ni gasto de Nexoon).
 * - RECIBIDO / PAGADO: dinero que realmente entró de clientes / salió a
 *   proveedores en el período (por fecha del pago, en moneda base a la tasa del
 *   pago; las anulaciones restan en su fecha).
 * - RETIROS DEL DUEÑO (Fase 31): gastos personales pagados con dinero de una
 *   cuenta. Bajan el saldo y el flujo de caja, pero NO son gasto del negocio:
 *   no cambian el causado ni la utilidad. Anular crea un compensatorio en la
 *   fecha de la anulación (como los traslados).
 * - FLUJO DE CAJA = recibido − pagado − retiros del dueño. Los traslados son
 *   dinero propio entre cuentas: no son flujo.
 * - PENDIENTE: saldo hoy de los documentos abiertos (a la tasa de emisión).
 *
 * Es un control gerencial: no reemplaza la contabilidad oficial.
 */
const { QueryTypes } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, Client, FinancialAccount, Project } = require('../api/models');
const { findInCompany } = require('../utils/tenant');
const { addDays } = require('../utils/dates');
const { addDecimal, compareDecimal, divideDecimal, normalizeDecimal, subtractDecimal } = require('../utils/decimal');
const currencyService = require('./currency.service');
const { today } = require('./finance-document.helpers');

const MAX_MOVEMENTS = 2000;
const MAX_SUMMARY_DAYS = 731; // dos años

/**
 * Pagos que mueven dinero: confirmados y anulados (la anulación cuenta con su
 * compensatorio). Es lo mismo que «distinto de borrador», escrito como lista
 * para que MySQL use el índice por estado y fecha.
 */
const MOVING_PAYMENT_STATUSES = "('confirmed', 'void')";

const select = (sql, replacements, transaction) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT, transaction });
const money = (value) => normalizeDecimal(value ?? '0', 2);

/* ------------------------------- saldos ------------------------------- */

/**
 * Movimiento neto por cuenta hasta una fecha (incluida), en la moneda de cada cuenta.
 * @returns {Map<accountId, string>}
 */
async function netMovementsUntil(companyId, date, accountIds = null, transaction) {
  const accountFilter = (column) => (accountIds ? `AND ${column} IN (:accountIds)` : '');
  const rows = await select(
    `SELECT account_id, SUM(delta) AS delta FROM (
       SELECT financial_account_id AS account_id,
              CASE WHEN direction = 'incoming' THEN amount ELSE -amount END AS delta
         FROM payments
        WHERE company_id = :companyId AND status IN ${MOVING_PAYMENT_STATUSES} AND payment_date <= :date ${accountFilter('financial_account_id')}
       UNION ALL
       SELECT to_account_id, amount_to FROM account_transfers
        WHERE company_id = :companyId AND transfer_date <= :date ${accountFilter('to_account_id')}
       UNION ALL
       SELECT from_account_id, -amount_from FROM account_transfers
        WHERE company_id = :companyId AND transfer_date <= :date ${accountFilter('from_account_id')}
       UNION ALL
       SELECT financial_account_id, CASE WHEN kind = 'withdrawal' THEN -amount ELSE amount END FROM owner_withdrawals
        WHERE company_id = :companyId AND withdrawal_date <= :date ${accountFilter('financial_account_id')}
       UNION ALL
       SELECT financial_account_id, CASE WHEN kind = 'investment' THEN -amount ELSE amount END FROM coffee_investments
        WHERE company_id = :companyId AND financial_account_id IS NOT NULL AND investment_date <= :date ${accountFilter('financial_account_id')}
       UNION ALL
       SELECT financial_account_id, CASE WHEN kind = 'payroll' THEN -amount ELSE amount END FROM coffee_payrolls
        WHERE company_id = :companyId AND financial_account_id IS NOT NULL AND pay_date <= :date ${accountFilter('financial_account_id')}
       UNION ALL
       SELECT financial_account_id, CASE WHEN kind = 'sale' THEN amount ELSE -amount END FROM coffee_sales
        WHERE company_id = :companyId AND financial_account_id IS NOT NULL AND sale_date <= :date ${accountFilter('financial_account_id')}
     ) movements
     GROUP BY account_id`,
    { companyId, date, accountIds },
    transaction
  );
  return new Map(rows.map((r) => [r.account_id, money(r.delta)]));
}

/** Saldo de una cuenta al cierre de `date` (antes del saldo inicial: no tiene saldo). */
function balanceOf(account, net, date) {
  if (date < account.openingDate) return null;
  return addDecimal(account.openingBalance, net.get(account.id) ?? '0');
}

/** Saldo de UNA cuenta al cierre de `date` (null antes de su saldo inicial). */
async function accountBalance(companyId, account, date, transaction) {
  const net = await netMovementsUntil(companyId, date, [account.id], transaction);
  return balanceOf(account, net, date);
}

/**
 * Saldos de las cuentas al cierre de una fecha y totales por moneda (no se
 * suman monedas distintas: no se inventa una tasa).
 */
async function balances(companyId, { date, includeInactive = false } = {}) {
  const asOf = date ?? (await today(companyId));
  const where = { companyId, ...(includeInactive ? {} : { isActive: true }) };
  const accounts = await FinancialAccount.findAll({ where, order: [['isActive', 'DESC'], ['name', 'ASC']] });
  const net = await netMovementsUntil(companyId, asOf);

  const totals = new Map();
  const rows = accounts.map((a) => {
    const balance = balanceOf(a, net, asOf);
    if (balance !== null) totals.set(a.currencyCode, addDecimal(totals.get(a.currencyCode) ?? '0', balance));
    return {
      id: a.id,
      name: a.name,
      type: a.type,
      currencyCode: a.currencyCode,
      bankName: a.bankName,
      accountLast4: a.accountLast4,
      isActive: a.isActive,
      openingDate: a.openingDate,
      balance,
    };
  });
  return {
    date: asOf,
    accounts: rows,
    totalsByCurrency: [...totals].map(([currencyCode, balance]) => ({ currencyCode, balance })).sort((x, y) => x.currencyCode.localeCompare(y.currencyCode)),
  };
}

/**
 * Libro de una cuenta: saldo al iniciar el período, cada movimiento con su
 * saldo acumulado y saldo final. Por defecto, el mes en curso.
 */
async function movements(companyId, accountId, { dateFrom, dateTo } = {}, { canSeePersonal = false, canSeeCoffee = false } = {}) {
  const account = await findInCompany(FinancialAccount, companyId, accountId, { notFoundMessage: 'Cuenta no encontrada' });
  const currentDay = await today(companyId);
  const to = dateTo ?? currentDay;
  const from = dateFrom ?? `${to.slice(0, 7)}-01`;
  if (from > to) throw AppError.validation([{ field: 'dateFrom', location: 'query', message: 'La fecha inicial no puede ser posterior a la final' }]);

  const start = from < account.openingDate ? account.openingDate : from;
  const openingNet = await netMovementsUntil(companyId, addDays(start, -1), [account.id]);
  const openingBalance = addDecimal(account.openingBalance, openingNet.get(account.id) ?? '0');

  const rows = await select(
    `SELECT * FROM (
       SELECT p.id, 'payment' AS source, p.kind, p.direction, p.status, p.code, p.payment_date AS date,
              CASE WHEN p.direction = 'incoming' THEN p.amount ELSE -p.amount END AS amount,
              COALESCE(c.name, v.name) AS counterparty, p.reference, p.created_at
         FROM payments p
         LEFT JOIN clients c ON c.id = p.client_id
         LEFT JOIN vendors v ON v.id = p.vendor_id
        WHERE p.company_id = :companyId AND p.financial_account_id = :accountId AND p.status IN ${MOVING_PAYMENT_STATUSES}
          AND p.payment_date BETWEEN :start AND :to
       UNION ALL
       SELECT t.id, 'transfer', t.kind, 'incoming', t.status, t.code, t.transfer_date, t.amount_to, o.name, t.reference, t.created_at
         FROM account_transfers t JOIN financial_accounts o ON o.id = t.from_account_id
        WHERE t.company_id = :companyId AND t.to_account_id = :accountId AND t.transfer_date BETWEEN :start AND :to
       UNION ALL
       SELECT t.id, 'transfer', t.kind, 'outgoing', t.status, t.code, t.transfer_date, -t.amount_from, o.name, t.reference, t.created_at
         FROM account_transfers t JOIN financial_accounts o ON o.id = t.to_account_id
        WHERE t.company_id = :companyId AND t.from_account_id = :accountId AND t.transfer_date BETWEEN :start AND :to
       UNION ALL
       SELECT w.id, 'withdrawal', w.kind, CASE WHEN w.kind = 'withdrawal' THEN 'outgoing' ELSE 'incoming' END, w.status,
              COALESCE(w.code, o.code), w.withdrawal_date,
              CASE WHEN w.kind = 'withdrawal' THEN -w.amount ELSE w.amount END,
              'Retiro del dueño', ${canSeePersonal ? 'w.description' : 'NULL'}, w.created_at
         FROM owner_withdrawals w LEFT JOIN owner_withdrawals o ON o.id = w.reverses_withdrawal_id
        WHERE w.company_id = :companyId AND w.financial_account_id = :accountId AND w.withdrawal_date BETWEEN :start AND :to
       UNION ALL
       SELECT ci.id, 'coffee', ci.kind, CASE WHEN ci.kind = 'investment' THEN 'outgoing' ELSE 'incoming' END, ci.status,
              COALESCE(ci.code, co.code), ci.investment_date,
              CASE WHEN ci.kind = 'investment' THEN -ci.amount ELSE ci.amount END,
              'Inversión NexCoffe', ${canSeeCoffee ? 'ci.description' : 'NULL'}, ci.created_at
         FROM coffee_investments ci LEFT JOIN coffee_investments co ON co.id = ci.reverses_investment_id
        WHERE ci.company_id = :companyId AND ci.financial_account_id = :accountId AND ci.investment_date BETWEEN :start AND :to
       UNION ALL
       SELECT cp.id, 'coffee_payroll', cp.kind, CASE WHEN cp.kind = 'payroll' THEN 'outgoing' ELSE 'incoming' END, cp.status,
              COALESCE(cp.code, cpo.code), cp.pay_date,
              CASE WHEN cp.kind = 'payroll' THEN -cp.amount ELSE cp.amount END,
              'Recolectores NexCoffe',
              ${canSeeCoffee ? "CONCAT('Semana del ', DATE_FORMAT(cp.week_start, '%d/%m/%Y'), ' · ', cp.pickers, ' recolector(es)')" : 'NULL'}, cp.created_at
         FROM coffee_payrolls cp LEFT JOIN coffee_payrolls cpo ON cpo.id = cp.reverses_payroll_id
        WHERE cp.company_id = :companyId AND cp.financial_account_id = :accountId AND cp.pay_date BETWEEN :start AND :to
       UNION ALL
       SELECT cs.id, 'coffee_sale', cs.kind, CASE WHEN cs.kind = 'sale' THEN 'incoming' ELSE 'outgoing' END, cs.status,
              COALESCE(cs.code, cso.code), cs.sale_date,
              CASE WHEN cs.kind = 'sale' THEN cs.amount ELSE -cs.amount END,
              'Venta de café NexCoffe', ${canSeeCoffee ? 'cs.buyer' : 'NULL'}, cs.created_at
         FROM coffee_sales cs LEFT JOIN coffee_sales cso ON cso.id = cs.reverses_sale_id
        WHERE cs.company_id = :companyId AND cs.financial_account_id = :accountId AND cs.sale_date BETWEEN :start AND :to
     ) m
     ORDER BY date ASC, created_at ASC, id ASC
     LIMIT ${MAX_MOVEMENTS + 1}`,
    { companyId, accountId: account.id, start, to }
  );
  if (rows.length > MAX_MOVEMENTS) {
    throw AppError.validation([{ field: 'dateFrom', location: 'query', message: `El período tiene más de ${MAX_MOVEMENTS} movimientos: acórtalo` }]);
  }

  let running = openingBalance;
  let inflows = '0.00';
  let outflows = '0.00';
  const entries = rows.map((r) => {
    const amount = money(r.amount);
    running = addDecimal(running, amount);
    if (amount.startsWith('-')) outflows = subtractDecimal(outflows, amount);
    else inflows = addDecimal(inflows, amount);
    return {
      id: r.id,
      source: r.source,
      kind: r.kind,
      direction: r.direction,
      status: r.status,
      code: r.code,
      date: r.date,
      amount,
      counterparty: r.counterparty,
      reference: r.reference,
      balance: running,
    };
  });

  return {
    account: { id: account.id, name: account.name, type: account.type, currencyCode: account.currencyCode, openingDate: account.openingDate },
    dateFrom: start,
    dateTo: to,
    openingBalance,
    inflows,
    outflows,
    closingBalance: running,
    movements: entries,
  };
}

/* -------------------------- resumen financiero -------------------------- */

function monthsBetween(from, to) {
  const months = [];
  let [y, m] = from.slice(0, 7).split('-').map(Number);
  const [ty, tm] = to.slice(0, 7).split('-').map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    months.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return months;
}

/** Facturado (cuentas por cobrar) o causado (por pagar) por mes, en moneda base. */
async function documentTotals(table, companyId, from, to) {
  return select(
    `SELECT DATE_FORMAT(issue_date, '%Y-%m') AS month,
            COUNT(*) AS documents,
            SUM(ROUND(subtotal * exchange_rate, 2)) AS subtotal,
            SUM(ROUND(tax_amount * exchange_rate, 2)) AS tax,
            SUM(total_base) AS total
       FROM ${table}
      WHERE company_id = :companyId AND status IN ('issued', 'partially_paid', 'paid')
        AND issue_date BETWEEN :from AND :to
      GROUP BY month`,
    { companyId, from, to }
  );
}

/** Pendiente hoy de los documentos abiertos, a la tasa de emisión. */
async function outstanding(table, companyId, currentDay) {
  const [row] = await select(
    `SELECT COUNT(*) AS documents,
            SUM(ROUND((total - amount_paid) * exchange_rate, 2)) AS balance,
            SUM(CASE WHEN due_date < :currentDay THEN ROUND((total - amount_paid) * exchange_rate, 2) ELSE 0 END) AS overdue,
            SUM(CASE WHEN due_date < :currentDay THEN 1 ELSE 0 END) AS overdueDocuments
       FROM ${table}
      WHERE company_id = :companyId AND status IN ('issued', 'partially_paid')`,
    { companyId, currentDay }
  );
  return {
    documents: Number(row.documents),
    balance: money(row.balance),
    overdue: money(row.overdue),
    overdueDocuments: Number(row.overdueDocuments ?? 0),
  };
}

/**
 * Resumen del período en moneda base. Utilidad (Fase 32) = lo cobrado − lo
 * pagado, sin IVA (`collected`, `spent`); lo facturado y lo causado se
 * informan aparte.
 * @param {{ dateFrom?: string, dateTo?: string }} filters (por defecto, el mes en curso)
 * @param {{ periodOnly?: boolean }} options periodOnly: solo las cifras del
 *   período (facturado, causado, recibido, pagado y meses); sin retenciones,
 *   pendientes ni saldos de cuentas, que no dependen del período (el dashboard
 *   las pide una sola vez).
 */
async function summary(companyId, { dateFrom, dateTo } = {}, { periodOnly = false } = {}) {
  const { baseCurrency } = await currencyService.getBaseCurrency(companyId);
  const currentDay = await today(companyId);
  const to = dateTo ?? currentDay;
  const from = dateFrom ?? `${to.slice(0, 7)}-01`;
  if (from > to) throw AppError.validation([{ field: 'dateFrom', location: 'query', message: 'La fecha inicial no puede ser posterior a la final' }]);
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > MAX_SUMMARY_DAYS) {
    throw AppError.validation([{ field: 'dateFrom', location: 'query', message: 'El período máximo es de dos años' }]);
  }

  const [invoicedRows, incurredRows, cashRows, withdrawalRows, coffeeRows, coffeeSaleRows, withholdingRows, receivablesOpen, payablesOpen, accountBalances] = await Promise.all([
    documentTotals('receivables', companyId, from, to),
    documentTotals('payables', companyId, from, to),
    // Recibido de clientes y pagado a proveedores (las compensaciones conservan el tercero y restan).
    select(
      `SELECT DATE_FORMAT(payment_date, '%Y-%m') AS month,
              SUM(CASE WHEN client_id IS NOT NULL THEN (CASE WHEN direction = 'incoming' THEN amount_base ELSE -amount_base END) ELSE 0 END) AS received,
              SUM(CASE WHEN vendor_id IS NOT NULL THEN (CASE WHEN direction = 'outgoing' THEN amount_base ELSE -amount_base END) ELSE 0 END) AS paid
         FROM payments
        WHERE company_id = :companyId AND status IN ${MOVING_PAYMENT_STATUSES} AND payment_date BETWEEN :from AND :to
        GROUP BY month`,
      { companyId, from, to }
    ),
    // Retiros del dueño (Fase 31): salen de caja sin ser gasto del negocio; los compensatorios restan en su fecha.
    select(
      `SELECT DATE_FORMAT(withdrawal_date, '%Y-%m') AS month,
              SUM(CASE WHEN kind = 'withdrawal' THEN amount_base ELSE -amount_base END) AS withdrawals
         FROM owner_withdrawals
        WHERE company_id = :companyId AND withdrawal_date BETWEEN :from AND :to
        GROUP BY month`,
      { companyId, from, to }
    ),
    // Lo que sale hacia NexCoffe desde cuentas de NexCore: inversiones y gastos (Fase 34) y pagos a
    // recolectores (Fase 35). Sale de caja, no es gasto de Nexoon.
    select(
      `SELECT month, SUM(coffee) AS coffee FROM (
         SELECT DATE_FORMAT(investment_date, '%Y-%m') AS month, CASE WHEN kind = 'investment' THEN amount_base ELSE -amount_base END AS coffee
           FROM coffee_investments
          WHERE company_id = :companyId AND financial_account_id IS NOT NULL AND investment_date BETWEEN :from AND :to
         UNION ALL
         SELECT DATE_FORMAT(pay_date, '%Y-%m'), CASE WHEN kind = 'payroll' THEN amount_base ELSE -amount_base END
           FROM coffee_payrolls
          WHERE company_id = :companyId AND financial_account_id IS NOT NULL AND pay_date BETWEEN :from AND :to
       ) c
       GROUP BY month`,
      { companyId, from, to }
    ),
    // Ventas de café (Fase 35) que entran a cuentas de NexCore: entra a caja, no es ingreso de Nexoon.
    select(
      `SELECT DATE_FORMAT(sale_date, '%Y-%m') AS month,
              SUM(CASE WHEN kind = 'sale' THEN amount_base ELSE -amount_base END) AS sales
         FROM coffee_sales
        WHERE company_id = :companyId AND financial_account_id IS NOT NULL AND sale_date BETWEEN :from AND :to
        GROUP BY month`,
      { companyId, from, to }
    ),
    // Retenciones vigentes aplicadas en el período (a la tasa de emisión del documento).
    periodOnly ? null : select(
      `SELECT SUM(CASE WHEN a.receivable_id IS NOT NULL THEN ROUND(a.amount * r.exchange_rate, 2) ELSE 0 END) AS byClients,
              SUM(CASE WHEN a.payable_id IS NOT NULL THEN ROUND(a.amount * b.exchange_rate, 2) ELSE 0 END) AS toVendors
         FROM payment_allocations a
         JOIN payments p ON p.id = a.payment_id
         LEFT JOIN receivables r ON r.id = a.receivable_id
         LEFT JOIN payables b ON b.id = a.payable_id
        WHERE a.company_id = :companyId AND a.kind = 'withholding' AND a.status = 'active'
          AND p.payment_date BETWEEN :from AND :to`,
      { companyId, from, to }
    ),
    periodOnly ? null : outstanding('receivables', companyId, currentDay),
    periodOnly ? null : outstanding('payables', companyId, currentDay),
    periodOnly ? null : balances(companyId, { date: to }),
  ]);
  // Fase 32 (32.2): utilidad = lo cobrado − lo pagado, sin IVA (cash-profit.service).
  const cashProfit = require('./cash-profit.service');
  const [incomeAdjustments, expenseAdjustments] = await Promise.all([
    cashProfit.adjustmentsByMonth(companyId, 'income', { from, to }),
    cashProfit.adjustmentsByMonth(companyId, 'expense', { from, to }),
  ]);

  const months = monthsBetween(from, to).map((month) => ({
    month, invoiced: '0.00', incurred: '0.00', collected: '0.00', spent: '0.00', profit: '0.00', received: '0.00', paid: '0.00', withdrawals: '0.00', coffeeInvestments: '0.00', coffeeSales: '0.00', netCashFlow: '0.00',
  }));
  const byMonth = new Map(months.map((m) => [m.month, m]));
  const sum = (rows, field) => rows.reduce((acc, r) => addDecimal(acc, money(r[field])), '0.00');

  for (const r of invoicedRows) byMonth.get(r.month).invoiced = money(r.subtotal);
  for (const r of incurredRows) byMonth.get(r.month).incurred = money(r.subtotal);
  for (const r of cashRows) Object.assign(byMonth.get(r.month), { received: money(r.received), paid: money(r.paid) });
  for (const r of withdrawalRows) byMonth.get(r.month).withdrawals = money(r.withdrawals);
  for (const r of coffeeRows) byMonth.get(r.month).coffeeInvestments = money(r.coffee);
  for (const r of coffeeSaleRows) byMonth.get(r.month).coffeeSales = money(r.sales);
  for (const m of months) {
    m.collected = addDecimal(m.received, incomeAdjustments.get(m.month) ?? '0.00');
    m.spent = addDecimal(m.paid, expenseAdjustments.get(m.month) ?? '0.00');
    m.profit = subtractDecimal(m.collected, m.spent);
    m.netCashFlow = addDecimal(subtractDecimal(subtractDecimal(subtractDecimal(m.received, m.paid), m.withdrawals), m.coffeeInvestments), m.coffeeSales);
  }

  const invoiced = { documents: invoicedRows.reduce((n, r) => n + Number(r.documents), 0), subtotal: sum(invoicedRows, 'subtotal'), tax: sum(invoicedRows, 'tax'), total: sum(invoicedRows, 'total') };
  const incurred = { documents: incurredRows.reduce((n, r) => n + Number(r.documents), 0), subtotal: sum(incurredRows, 'subtotal'), tax: sum(incurredRows, 'tax'), total: sum(incurredRows, 'total') };
  const received = sum(cashRows, 'received');
  const paid = sum(cashRows, 'paid');
  const withdrawals = sum(withdrawalRows, 'withdrawals');
  const coffeeInvestments = sum(coffeeRows, 'coffee');
  const coffeeSales = sum(coffeeSaleRows, 'sales');
  const collected = months.reduce((acc, m) => addDecimal(acc, m.collected), '0.00');
  const spent = months.reduce((acc, m) => addDecimal(acc, m.spent), '0.00');

  return {
    baseCurrency,
    dateFrom: from,
    dateTo: to,
    invoiced,
    incurred,
    // Lo cobrado y lo pagado sin IVA (con retenciones): la utilidad (Fase 32).
    collected,
    spent,
    profit: subtractDecimal(collected, spent),
    received,
    paid,
    withdrawals,
    // NexCoffe desde/hacia cuentas de NexCore: lo que sale (inversiones, gastos y recolectores) y lo que
    // entra por ventas de café. Mueve la caja, no la utilidad de Nexoon.
    coffeeInvestments,
    coffeeSales,
    netCashFlow: addDecimal(subtractDecimal(subtractDecimal(subtractDecimal(received, paid), withdrawals), coffeeInvestments), coffeeSales),
    ...(periodOnly
      ? {}
      : {
          withholdings: { byClients: money(withholdingRows[0]?.byClients), toVendors: money(withholdingRows[0]?.toVendors) },
          receivables: receivablesOpen,
          payables: payablesOpen,
          accounts: { date: accountBalances.date, totalsByCurrency: accountBalances.totalsByCurrency },
        }),
    months,
  };
}

/* ------------------- resumen de un cliente y de un proyecto ------------------- */

/**
 * Totales de documentos emitidos (sin borradores ni anulados) de una tabla,
 * filtrados por una columna (cliente, proveedor o proyecto). En moneda base a
 * la tasa de emisión, y además por moneda (sin convertir).
 */
async function documentTotalsBy(table, column, companyId, id, currentDay) {
  const params = { companyId, id, currentDay };
  const where = `company_id = :companyId AND ${column} = :id AND status IN ('issued', 'partially_paid', 'paid')`;
  const [[base], byCurrency] = await Promise.all([
    select(
      `SELECT COUNT(*) AS documents,
              SUM(CASE WHEN status IN ('issued', 'partially_paid') THEN 1 ELSE 0 END) AS openDocuments,
              SUM(CASE WHEN status IN ('issued', 'partially_paid') AND due_date < :currentDay THEN 1 ELSE 0 END) AS overdueDocuments,
              SUM(ROUND(subtotal * exchange_rate, 2)) AS subtotal,
              SUM(total_base) AS total,
              SUM(ROUND(amount_paid * exchange_rate, 2)) AS paid,
              SUM(ROUND((total - amount_paid) * exchange_rate, 2)) AS balance,
              SUM(CASE WHEN status IN ('issued', 'partially_paid') AND due_date < :currentDay THEN ROUND((total - amount_paid) * exchange_rate, 2) ELSE 0 END) AS overdue
         FROM ${table} WHERE ${where}`,
      params
    ),
    select(
      `SELECT currency_code AS currencyCode, SUM(total) AS total, SUM(amount_paid) AS paid, SUM(total - amount_paid) AS balance,
              SUM(CASE WHEN status IN ('issued', 'partially_paid') AND due_date < :currentDay THEN total - amount_paid ELSE 0 END) AS overdue
         FROM ${table} WHERE ${where}
        GROUP BY currency_code ORDER BY currency_code`,
      params
    ),
  ]);
  return {
    documents: Number(base.documents),
    openDocuments: Number(base.openDocuments ?? 0),
    overdueDocuments: Number(base.overdueDocuments ?? 0),
    subtotal: money(base.subtotal),
    total: money(base.total),
    paid: money(base.paid),
    balance: money(base.balance),
    overdue: money(base.overdue),
    byCurrency: byCurrency.map((r) => ({ currencyCode: r.currencyCode, total: money(r.total), paid: money(r.paid), balance: money(r.balance), overdue: money(r.overdue) })),
  };
}

/**
 * Lo que un cliente le debe a Nexoon (ficha del cliente): facturado, cobrado,
 * pendiente y vencido en moneda base a la tasa de emisión, por moneda, y su
 * saldo a favor (pagos confirmados aún sin aplicar), por moneda.
 */
async function clientSummary(companyId, clientId) {
  const client = await findInCompany(Client, companyId, clientId, { notFoundMessage: 'Cliente no encontrado' });
  const { baseCurrency } = await currencyService.getBaseCurrency(companyId);
  const currentDay = await today(companyId);
  const [receivables, credit] = await Promise.all([
    documentTotalsBy('receivables', 'client_id', companyId, client.id, currentDay),
    select(
      `SELECT currency_code AS currencyCode, SUM(amount - amount_allocated) AS amount
         FROM payments
        WHERE company_id = :companyId AND client_id = :clientId AND kind = 'payment' AND status = 'confirmed' AND amount > amount_allocated
        GROUP BY currency_code ORDER BY currency_code`,
      { companyId, clientId: client.id }
    ),
  ]);
  return {
    baseCurrency,
    receivables,
    credit: credit.map((r) => ({ currencyCode: r.currencyCode, amount: money(r.amount) })),
  };
}

/**
 * Parte de los servidores que le corresponde a un proyecto (tarea 15.3): cada
 * cuenta por pagar emitida de un servidor aporta su subtotal (moneda base, a la
 * tasa de emisión) × el porcentaje del proyecto en el reparto VIGENTE EN LA
 * FECHA DE EMISIÓN. Así cambiar el reparto hoy no reescribe meses pasados, y el
 * costo no se imputa dos veces (la factura no tiene proyecto directo).
 */
async function serverShareOf(companyId, projectId) {
  const rows = await select(
    `SELECT s.id, s.name, COUNT(*) AS documents,
            SUM(ROUND(ROUND(b.subtotal * b.exchange_rate, 2) * sp.allocation_pct / 100, 2)) AS share
       FROM payables b
       JOIN server_projects sp ON sp.company_id = b.company_id AND sp.server_id = b.server_id AND sp.project_id = :projectId
                              AND sp.valid_from <= b.issue_date AND (sp.valid_to IS NULL OR sp.valid_to >= b.issue_date)
       JOIN servers s ON s.id = b.server_id
      WHERE b.company_id = :companyId AND b.status IN ('issued', 'partially_paid', 'paid')
      GROUP BY s.id, s.name
      ORDER BY s.name`,
    { companyId, projectId }
  );
  const servers = rows.map((r) => ({ id: r.id, name: r.name, documents: Number(r.documents), subtotal: money(r.share) }));
  return { subtotal: servers.reduce((sum, r) => addDecimal(sum, r.subtotal), '0.00'), servers };
}

/**
 * Costo de las horas del equipo en un proyecto (tarea 19.4): suma de los
 * montos congelados de `time_entries` (moneda base). Las horas de
 * colaboradores sin costo por hora se cuentan aparte (`minutesWithoutCost`)
 * para que se sepa que el costo está incompleto. Sin detalle por persona:
 * el costo de cada colaborador solo se ve con team.costs.
 */
async function laborCostsOf(companyId, projectId) {
  const [row] = await select(
    `SELECT COUNT(*) AS entries, COALESCE(SUM(minutes), 0) AS minutes, SUM(cost_amount) AS cost,
            COALESCE(SUM(CASE WHEN hourly_cost IS NULL THEN minutes ELSE 0 END), 0) AS minutesWithoutCost
       FROM time_entries WHERE company_id = :companyId AND project_id = :projectId`,
    { companyId, projectId }
  );
  const minutes = Number(row.minutes);
  return {
    subtotal: money(row.cost),
    entries: Number(row.entries),
    minutes,
    hours: divideDecimal(String(minutes), '60', { aScale: 0, bScale: 0, resultScale: 2 }),
    minutesWithoutCost: Number(row.minutesWithoutCost),
  };
}

/**
 * Rentabilidad gerencial de un proyecto (ficha del proyecto). Desde la Fase 32
 * (32.2) en base a lo COBRADO y lo PAGADO, sin IVA (cash-profit.service):
 * - cobrado: lo aplicado de los pagos de clientes a sus cuentas por cobrar
 *   (incluidas las cuotas de sus ventas);
 * - costos pagados: lo pagado de sus cuentas por pagar y su parte de lo pagado
 *   de los servidores (reparto vigente en la emisión de cada cuenta);
 * - horas del equipo: costo congelado de las horas registradas (19.4).
 * Utilidad = cobrado − (directos pagados + servidores pagados + horas).
 * `invoiced`, `costs` y `serverCosts` (lo facturado y lo causado) siguen como
 * referencia: lo pendiente por cobrar y por pagar.
 */
async function projectSummary(companyId, projectId) {
  const project = await findInCompany(Project, companyId, projectId, { notFoundMessage: 'Proyecto no encontrado' });
  const { baseCurrency } = await currencyService.getBaseCurrency(companyId);
  const currentDay = await today(companyId);
  const cashProfit = require('./cash-profit.service');
  const [invoiced, costs, serverCosts, laborCosts, collected, directPaid, serversPaid] = await Promise.all([
    documentTotalsBy('receivables', 'project_id', companyId, project.id, currentDay),
    documentTotalsBy('payables', 'project_id', companyId, project.id, currentDay),
    serverShareOf(companyId, project.id),
    laborCostsOf(companyId, project.id),
    cashProfit.netBy(companyId, 'income', 'project_id', null, { ids: [project.id] }),
    cashProfit.netBy(companyId, 'expense', 'project_id', null, { ids: [project.id] }),
    cashProfit.serverShareByProject(companyId, null, { projectId: project.id }),
  ]);
  const collectedAmount = collected.get(project.id) ?? '0.00';
  const paidCosts = { direct: directPaid.get(project.id) ?? '0.00', servers: serversPaid.get(project.id) ?? '0.00' };
  const totalCosts = addDecimal(addDecimal(paidCosts.direct, paidCosts.servers), laborCosts.subtotal);
  const margin = subtractDecimal(collectedAmount, totalCosts);
  return {
    baseCurrency,
    invoiced,
    costs,
    serverCosts,
    laborCosts,
    // Fase 32: la utilidad.
    collected: collectedAmount,
    paidCosts,
    totalCosts,
    margin,
    /** Utilidad ÷ cobrado (fracción con 4 decimales, p. ej. "0.6250"); null si no se ha cobrado nada. */
    marginRatio: compareDecimal(collectedAmount, '0') > 0 ? divideDecimal(margin, collectedAmount, { resultScale: 4 }) : null,
  };
}

module.exports = { balances, accountBalance, movements, summary, netMovementsUntil, clientSummary, projectSummary };
