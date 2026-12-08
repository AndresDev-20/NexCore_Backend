'use strict';

/**
 * Resumen por contrato y renovaciones de contratos (Fase 17, tarea 17.4).
 *
 * - Resumen (finance.read): lo facturado, cobrado, pendiente y vencido de los
 *   cobros de sus servicios recurrentes (cuentas por cobrar emitidas, sin
 *   borradores ni anuladas), en moneda base a la tasa de emisión y por moneda;
 *   los borradores pendientes de emitir; por servicio, lo facturado; y su MRR
 *   de hoy por moneda. La rentabilidad (costos) se mide en su proyecto.
 * - Renovaciones: contratos activos o suspendidos cuyo fin o fecha límite de
 *   aviso cae dentro de `days` días, incluido lo ya pasado.
 */
const { Op, QueryTypes } = require('sequelize');
const { sequelize, Client, Contract, RecurringService } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { addDays, daysBetween } = require('../utils/dates');
const { addDecimal, normalizeDecimal } = require('../utils/decimal');
const currencyService = require('./currency.service');
const { monthlyAmount } = require('./recurring-service.service');
const { today } = require('./finance-document.helpers');

const money = (value) => normalizeDecimal(value ?? '0', 2);
const select = (sql, replacements) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });

async function summary(companyId, contractId) {
  const contract = await findInCompany(Contract, companyId, contractId, { notFoundMessage: 'Contrato no encontrado' });
  const { baseCurrency } = await currencyService.getBaseCurrency(companyId);
  const day = await today(companyId);
  const params = { companyId, contractId: contract.id, day };
  const issued = "r.status IN ('issued', 'partially_paid', 'paid')";
  const fromContract = `FROM receivables r JOIN recurring_services s ON s.id = r.recurring_service_id
                        WHERE r.company_id = :companyId AND s.contract_id = :contractId`;

  const [[base], byCurrency, drafts, perService, services] = await Promise.all([
    select(
      `SELECT COUNT(*) AS documents,
              SUM(ROUND(r.subtotal * r.exchange_rate, 2)) AS subtotal,
              SUM(r.total_base) AS total,
              SUM(ROUND(r.amount_paid * r.exchange_rate, 2)) AS paid,
              SUM(CASE WHEN r.status IN ('issued', 'partially_paid') THEN ROUND((r.total - r.amount_paid) * r.exchange_rate, 2) ELSE 0 END) AS balance,
              SUM(CASE WHEN r.status IN ('issued', 'partially_paid') AND r.due_date < :day THEN ROUND((r.total - r.amount_paid) * r.exchange_rate, 2) ELSE 0 END) AS overdue
         ${fromContract} AND ${issued}`,
      params
    ),
    select(
      `SELECT r.currency_code AS currencyCode, SUM(r.total) AS total, SUM(r.amount_paid) AS paid,
              SUM(CASE WHEN r.status IN ('issued', 'partially_paid') THEN r.total - r.amount_paid ELSE 0 END) AS balance
         ${fromContract} AND ${issued}
        GROUP BY r.currency_code ORDER BY r.currency_code`,
      params
    ),
    select(`SELECT r.currency_code AS currencyCode, COUNT(*) AS documents, SUM(r.total) AS total ${fromContract} AND r.status = 'draft' GROUP BY r.currency_code`, params),
    select(
      `SELECT s.id, COUNT(*) AS documents, SUM(r.total) AS total, SUM(r.amount_paid) AS paid
         ${fromContract} AND ${issued}
        GROUP BY s.id`,
      params
    ),
    RecurringService.findAll({ where: tenantWhere(companyId, { contractId: contract.id }), order: [['name', 'ASC']] }),
  ]);

  const billedBy = new Map(perService.map((r) => [r.id, r]));
  const mrr = new Map();
  const live = (s) => s.status === 'active' && contract.status === 'active' && s.startDate <= day && (!s.endDate || s.endDate >= day);
  for (const s of services.filter(live)) mrr.set(s.currencyCode, addDecimal(mrr.get(s.currencyCode) ?? '0.00', monthlyAmount(s)));

  return {
    baseCurrency,
    invoiced: {
      documents: Number(base.documents),
      subtotal: money(base.subtotal),
      total: money(base.total),
      paid: money(base.paid),
      balance: money(base.balance),
      overdue: money(base.overdue),
      byCurrency: byCurrency.map((r) => ({ currencyCode: r.currencyCode, total: money(r.total), paid: money(r.paid), balance: money(r.balance) })),
    },
    drafts: drafts.map((r) => ({ currencyCode: r.currencyCode, documents: Number(r.documents), total: money(r.total) })),
    services: services.map((s) => {
      const billed = billedBy.get(s.id);
      return {
        id: s.id,
        name: s.name,
        status: s.status,
        currencyCode: s.currencyCode,
        billingCycle: s.billingCycle,
        nextBillingDate: s.nextBillingDate,
        documents: Number(billed?.documents ?? 0),
        invoiced: money(billed?.total),
        paid: money(billed?.paid),
      };
    }),
    mrr: [...mrr].map(([currencyCode, amount]) => ({ currencyCode, mrr: amount })).sort((a, b) => a.currencyCode.localeCompare(b.currencyCode)),
  };
}

/**
 * Contratos activos o suspendidos que terminan, o cuyo plazo de aviso vence,
 * desde ya (incluido lo pasado) hasta `days` días.
 */
async function renewals(companyId, { days = 60 } = {}) {
  const day = await today(companyId);
  const until = addDays(day, days);
  const contracts = await Contract.findAll({
    where: tenantWhere(companyId, { status: ['active', 'suspended'], endDate: { [Op.ne]: null } }),
    include: [{ model: Client, as: 'client', attributes: ['id', 'name'] }],
  });

  const items = [];
  for (const c of contracts) {
    const noticeDate = c.noticeDays !== null && c.noticeDays !== undefined ? addDays(c.endDate, -c.noticeDays) : null;
    // La próxima fecha que importa: el aviso si aún no pasó; si no, el fin.
    const nextDate = noticeDate && noticeDate >= day ? noticeDate : c.endDate;
    if (nextDate > until && c.endDate > until) continue;
    items.push({
      id: c.id,
      code: c.code,
      title: c.title,
      status: c.status,
      client: c.client ? { id: c.client.id, name: c.client.name } : null,
      endDate: c.endDate,
      daysToEnd: daysBetween(day, c.endDate),
      noticeDate,
      daysToNotice: noticeDate ? daysBetween(day, noticeDate) : null,
      autoRenew: c.autoRenew,
      renewalMonths: c.renewalMonths,
      nextDate,
      nextEvent: nextDate === noticeDate && noticeDate !== c.endDate ? 'notice' : 'end',
      isOverdue: c.endDate < day,
    });
  }
  items.sort((a, b) => a.nextDate.localeCompare(b.nextDate) || a.code.localeCompare(b.code));
  return { from: day, until, days, items };
}

module.exports = { summary, renewals };
