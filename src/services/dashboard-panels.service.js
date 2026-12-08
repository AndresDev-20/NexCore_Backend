'use strict';

/**
 * Paneles y alertas del dashboard (Fase 25, tarea 25.4). Solo lee.
 *
 * Paneles: próximas entregas, pagos pendientes, renovaciones y actividad
 * reciente. Alertas: lo que requiere atención, calculado de las secciones ya
 * permitidas (no consulta nada que el usuario no pueda ver).
 */
const { Op, QueryTypes } = require('sequelize');
const { sequelize, ProjectMilestone, Project, License, Product, Client, ProductInstallation, AuditLog, User } = require('../api/models');
const { tenantWhere } = require('../utils/tenant');
const { addDays, daysBetween } = require('../utils/dates');
const { normalizeDecimal } = require('../utils/decimal');
const { resolveScope, applyScope } = require('./project-access.service');
const contractInsights = require('./contract-insights.service');
const infrastructureRenewals = require('./infrastructure-renewals.service');
const { INSTALLATION_OFFLINE_AFTER_MINUTES } = require('../constants/products');

const DELIVERY_DAYS = 14;
const PAYMENT_DAYS = 7;
const RENEWAL_DAYS = 30;
const URGENT_DAYS = 7;
const PANEL_LIMIT = 8;
const ACTIVITY_LIMIT = 10;

const money = (value) => normalizeDecimal(value ?? '0', 2);

/* --------------------------------- paneles --------------------------------- */

/** Hitos pendientes vencidos o que vencen en DELIVERY_DAYS días, en proyectos visibles y no archivados. */
async function upcomingDeliveries(companyId, access, day) {
  const scope = await resolveScope(companyId, access);
  const { rows, count } = await ProjectMilestone.findAndCountAll({
    where: tenantWhere(companyId, { status: 'pending', dueDate: { [Op.lte]: addDays(day, DELIVERY_DAYS) } }),
    include: [{ model: Project, as: 'project', attributes: ['id', 'code', 'name'], where: applyScope({ archivedAt: null }, companyId, scope), required: true }],
    order: [['dueDate', 'ASC'], ['title', 'ASC']],
    limit: PANEL_LIMIT,
  });
  const overdue = await ProjectMilestone.count({
    where: tenantWhere(companyId, { status: 'pending', dueDate: { [Op.lt]: day } }),
    include: [{ model: Project, as: 'project', attributes: [], where: applyScope({ archivedAt: null }, companyId, scope), required: true }],
  });
  return {
    days: DELIVERY_DAYS,
    total: count,
    overdue,
    items: rows.map((m) => ({
      id: m.id,
      title: m.title,
      dueDate: m.dueDate,
      daysLeft: daysBetween(day, m.dueDate),
      isOverdue: m.dueDate < day,
      project: { id: m.project.id, code: m.project.code, name: m.project.name },
    })),
  };
}

/** Cuentas abiertas (por cobrar o por pagar) vencidas o que vencen en PAYMENT_DAYS días. */
async function openDocuments(table, partyTable, partyColumn, companyId, day) {
  const until = addDays(day, PAYMENT_DAYS);
  const replacements = { companyId, until };
  const where = `d.company_id = :companyId AND d.status IN ('issued', 'partially_paid') AND d.due_date <= :until`;
  const [rows, [totals]] = await Promise.all([
    sequelize.query(
      `SELECT d.id, d.code, d.concept, d.due_date AS dueDate, d.currency_code AS currencyCode,
              d.total - d.amount_paid AS balance, ROUND((d.total - d.amount_paid) * d.exchange_rate, 2) AS balanceBase,
              p.id AS partyId, p.name AS partyName
         FROM ${table} d JOIN ${partyTable} p ON p.id = d.${partyColumn}
        WHERE ${where}
        ORDER BY d.due_date ASC, d.code ASC
        LIMIT ${PANEL_LIMIT}`,
      { replacements, type: QueryTypes.SELECT }
    ),
    sequelize.query(`SELECT COUNT(*) AS documents, SUM(ROUND((d.total - d.amount_paid) * d.exchange_rate, 2)) AS balanceBase FROM ${table} d WHERE ${where}`, {
      replacements,
      type: QueryTypes.SELECT,
    }),
  ]);
  return {
    documents: Number(totals.documents),
    balanceBase: money(totals.balanceBase),
    items: rows.map((r) => ({
      id: r.id,
      code: r.code,
      concept: r.concept,
      dueDate: r.dueDate,
      daysLeft: daysBetween(day, r.dueDate),
      isOverdue: r.dueDate < day,
      currencyCode: r.currencyCode,
      balance: money(r.balance),
      balanceBase: money(r.balanceBase),
      party: { id: r.partyId, name: r.partyName },
    })),
  };
}

async function pendingPayments(companyId, day) {
  const [receivables, payables] = await Promise.all([
    openDocuments('receivables', 'clients', 'client_id', companyId, day),
    openDocuments('payables', 'vendors', 'vendor_id', companyId, day),
  ]);
  return { days: PAYMENT_DAYS, receivables, payables };
}

/**
 * Renovaciones de los próximos RENEWAL_DAYS días (y las vencidas) de las
 * fuentes que el usuario puede ver: contratos, infraestructura y fin de pruebas
 * de licencias. Los precios de infraestructura solo con infrastructure.financial.
 */
async function renewals(companyId, day, can) {
  const [contracts, infrastructure, trials] = await Promise.all([
    can('contracts.read') ? contractInsights.renewals(companyId, { days: RENEWAL_DAYS }) : null,
    can('infrastructure.read') ? infrastructureRenewals.upcoming(companyId, { days: RENEWAL_DAYS }, { canSeeCosts: can('infrastructure.financial') }) : null,
    can('licenses.read')
      ? License.findAll({
          where: tenantWhere(companyId, { status: 'trial', trialEndsOn: { [Op.between]: [day, addDays(day, RENEWAL_DAYS)] } }),
          include: [
            { model: Product, as: 'product', attributes: ['id', 'name'] },
            { model: Client, as: 'client', attributes: ['id', 'name'] },
          ],
        })
      : null,
  ]);

  const items = [
    ...(contracts?.items ?? []).map((c) => ({
      kind: 'contract',
      id: c.id,
      name: `${c.code} · ${c.title}`,
      date: c.nextDate,
      event: c.nextEvent,
      daysLeft: daysBetween(day, c.nextDate),
      isOverdue: c.isOverdue,
      autoRenew: c.autoRenew,
      client: c.client,
    })),
    ...(infrastructure?.items ?? []).map((i) => ({ ...i, event: i.kind === 'domain' ? 'expires' : 'renews' })),
    ...(trials ?? []).map((l) => ({
      kind: 'license_trial',
      id: l.id,
      name: l.product.name,
      date: l.trialEndsOn,
      event: 'trial_ends',
      daysLeft: daysBetween(day, l.trialEndsOn),
      isOverdue: false,
      client: { id: l.client.id, name: l.client.name },
    })),
  ].sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));

  return { days: RENEWAL_DAYS, total: items.length, urgent: items.filter((i) => i.daysLeft <= URGENT_DAYS).length, items: items.slice(0, PANEL_LIMIT) };
}

/**
 * Actividad reciente: de toda la empresa con audit.read; si no, solo la propia.
 * Sin valores anteriores ni nuevos (pueden incluir datos protegidos): quién,
 * qué acción, sobre qué registro y cuándo.
 */
async function recentActivity(companyId, userId, canSeeAll) {
  // Primero las últimas filas (por índice, sin las columnas JSON) y después sus
  // usuarios: unidas en una sola consulta, MySQL ordenaba toda la bitácora.
  const rows = await AuditLog.findAll({
    where: tenantWhere(companyId, canSeeAll ? {} : { userId }),
    attributes: ['id', 'userId', 'action', 'entityType', 'entityId', 'createdAt'],
    order: [['seq', 'DESC']],
    limit: ACTIVITY_LIMIT,
    raw: true,
  });
  const userIds = [...new Set(rows.map((r) => r.userId).filter(Boolean))];
  const users = userIds.length
    ? await User.findAll({ where: tenantWhere(companyId, { id: userIds }), attributes: ['id', 'fullName'], paranoid: false, raw: true })
    : [];
  const byId = new Map(users.map((u) => [u.id, u]));
  return {
    scope: canSeeAll ? 'company' : 'own',
    items: rows.map((r) => {
      const user = byId.get(r.userId);
      return {
        id: r.id,
        action: r.action,
        entityType: r.entityType,
        entityId: r.entityId,
        user: user ? { id: user.id, fullName: user.fullName } : null,
        createdAt: r.createdAt,
      };
    }),
  };
}

/** Instalaciones de producción activas que reportaron alguna vez y llevan más del límite sin heartbeat. */
async function offlineInstallations(companyId) {
  const limit = new Date(Date.now() - INSTALLATION_OFFLINE_AFTER_MINUTES * 60 * 1000);
  return ProductInstallation.count({
    where: tenantWhere(companyId, { status: 'active', environment: 'production', lastHeartbeatAt: { [Op.lt]: limit } }),
  });
}

/* --------------------------------- alertas --------------------------------- */

const SEVERITY_ORDER = { danger: 0, warning: 1, info: 2 };

/**
 * Alertas a partir de lo ya calculado (solo de secciones permitidas).
 * Cada una: { key, severity, count, amount?, currencies? }; sin alertas en cero.
 */
function alertsOf({ operations, finance, recurring, panels, offline }) {
  const alerts = [];
  const push = (key, severity, count, extra = {}) => {
    if (count > 0) alerts.push({ key, severity, count, ...extra });
  };

  if (finance) {
    push('receivables_overdue', 'danger', finance.receivables.overdueDocuments, { amount: finance.receivables.overdue });
    push('payables_overdue', 'warning', finance.payables.overdueDocuments, { amount: finance.payables.overdue });
  }
  if (operations.licenses) {
    push('licenses_suspended', 'danger', operations.licenses.byStatus.suspended);
    push('licenses_past_due', 'warning', operations.licenses.byStatus.past_due);
  }
  if (offline !== undefined) push('installations_offline', 'warning', offline);
  if (panels.upcomingDeliveries) push('deliveries_overdue', 'warning', panels.upcomingDeliveries.overdue);
  if (operations.myTasks) push('tasks_overdue', 'warning', operations.myTasks.overdue);
  if (panels.renewals) push('renewals_soon', 'warning', panels.renewals.urgent);

  const missing = new Set([...(finance?.cash.missingRates ?? []), ...(finance?.operatingCosts.infrastructureMonthly?.missingRates ?? []), ...(recurring?.missingRates ?? [])]);
  push('missing_exchange_rates', 'info', missing.size, { currencies: [...missing].sort() });

  return alerts.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || b.count - a.count || a.key.localeCompare(b.key));
}

module.exports = {
  upcomingDeliveries,
  pendingPayments,
  renewals,
  recentActivity,
  offlineInstallations,
  alertsOf,
  DELIVERY_DAYS,
  PAYMENT_DAYS,
  RENEWAL_DAYS,
  URGENT_DAYS,
};
