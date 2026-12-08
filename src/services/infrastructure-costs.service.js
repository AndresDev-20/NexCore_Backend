'use strict';

/**
 * Resumen de costos de infraestructura (Fase 15, tarea 15.3).
 *
 * Dos miradas que no se mezclan:
 * - REAL: cuentas por pagar emitidas de cada servidor en el período (por fecha
 *   de emisión, sin anuladas), subtotal en moneda base a la tasa de emisión.
 *   Se reparte con el prorrateo vigente en la fecha de cada factura: lo
 *   asignado a proyectos y lo no asignado (costo general de Nexoon).
 * - CONTRATADO (estimación): precio contratado de servidores, dominios y
 *   servicios vigentes, llevado a valor mensual según su periodicidad, por
 *   moneda (sin convertir: no se inventa una tasa). La periodicidad "other" no
 *   se estima.
 * Requiere infrastructure.financial.
 */
const { Op, QueryTypes } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, Domain, InfrastructureService, Server } = require('../api/models');
const { tenantWhere } = require('../utils/tenant');
const { addDecimal, divideDecimal, normalizeDecimal, subtractDecimal } = require('../utils/decimal');
const { BILLING_CYCLE_MONTHS } = require('../constants/infrastructure');
const currencyService = require('./currency.service');
const { today } = require('./finance-document.helpers');

const MAX_DAYS = 731; // dos años
const money = (value) => normalizeDecimal(value ?? '0', 2);

/** Precio contratado llevado a un mes; null si no hay precio o la periodicidad no es regular. */
function monthlyEstimate({ contractPrice, billingCycle }) {
  const months = BILLING_CYCLE_MONTHS[billingCycle];
  if (!contractPrice || !months) return null;
  return divideDecimal(contractPrice, String(months), { bScale: 0, resultScale: 2 });
}

/** Costo real de cada servidor en el período y cuánto de él quedó asignado a proyectos. */
async function realCosts(companyId, from, to) {
  return sequelize.query(
    `SELECT b.server_id AS serverId,
            COUNT(*) AS documents,
            SUM(ROUND(b.subtotal * b.exchange_rate, 2)) AS subtotal,
            SUM(COALESCE(a.allocated, 0)) AS allocated
       FROM payables b
       LEFT JOIN (
         SELECT b2.id, SUM(ROUND(ROUND(b2.subtotal * b2.exchange_rate, 2) * sp.allocation_pct / 100, 2)) AS allocated
           FROM payables b2
           JOIN server_projects sp ON sp.company_id = b2.company_id AND sp.server_id = b2.server_id
                                  AND sp.valid_from <= b2.issue_date AND (sp.valid_to IS NULL OR sp.valid_to >= b2.issue_date)
          WHERE b2.company_id = :companyId AND b2.server_id IS NOT NULL AND b2.status IN ('issued', 'partially_paid', 'paid')
            AND b2.issue_date BETWEEN :from AND :to
          GROUP BY b2.id
       ) a ON a.id = b.id
      WHERE b.company_id = :companyId AND b.server_id IS NOT NULL AND b.status IN ('issued', 'partially_paid', 'paid')
        AND b.issue_date BETWEEN :from AND :to
      GROUP BY b.server_id`,
    { replacements: { companyId, from, to }, type: QueryTypes.SELECT }
  );
}

/**
 * @param {{ dateFrom?: string, dateTo?: string }} filters (por defecto, el mes en curso)
 */
async function summary(companyId, { dateFrom, dateTo } = {}) {
  const { baseCurrency } = await currencyService.getBaseCurrency(companyId);
  const currentDay = await today(companyId);
  const to = dateTo ?? currentDay;
  const from = dateFrom ?? `${to.slice(0, 7)}-01`;
  if (from > to) throw AppError.validation([{ field: 'dateFrom', location: 'query', message: 'La fecha inicial no puede ser posterior a la final' }]);
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > MAX_DAYS) {
    throw AppError.validation([{ field: 'dateFrom', location: 'query', message: 'El período máximo es de dos años' }]);
  }

  const real = new Map((await realCosts(companyId, from, to)).map((r) => [r.serverId, r]));
  const [servers, domains, services] = await Promise.all([
    // Servidores vigentes o con costo real en el período.
    Server.findAll({
      where: tenantWhere(companyId, { [Op.or]: [{ status: { [Op.ne]: 'cancelled' } }, { id: [...real.keys()] }] }),
      order: [['name', 'ASC']],
    }),
    Domain.findAll({ where: tenantWhere(companyId, { status: 'active', contractPrice: { [Op.ne]: null } }) }),
    InfrastructureService.findAll({ where: tenantWhere(companyId, { status: { [Op.ne]: 'cancelled' }, contractPrice: { [Op.ne]: null } }) }),
  ]);

  const totals = { documents: 0, real: '0.00', allocatedToProjects: '0.00', general: '0.00' };
  const serverRows = servers.map((s) => {
    const r = real.get(s.id);
    const subtotal = money(r?.subtotal);
    const allocated = money(r?.allocated);
    const general = subtractDecimal(subtotal, allocated);
    totals.documents += Number(r?.documents ?? 0);
    totals.real = addDecimal(totals.real, subtotal);
    totals.allocatedToProjects = addDecimal(totals.allocatedToProjects, allocated);
    totals.general = addDecimal(totals.general, general);
    return {
      id: s.id,
      name: s.name,
      status: s.status,
      contracted: s.contractPrice
        ? { contractPrice: s.contractPrice, currencyCode: s.currencyCode, billingCycle: s.billingCycle, monthlyEstimate: monthlyEstimate(s) }
        : null,
      real: { documents: Number(r?.documents ?? 0), subtotal, allocatedToProjects: allocated, general },
    };
  });

  // Estimación mensual de lo contratado y vigente, por moneda.
  const byCurrency = new Map();
  const notEstimated = { servers: 0, domains: 0, services: 0 };
  const addEstimate = (group, record) => {
    if (!record.contractPrice) return;
    const estimate = monthlyEstimate(record);
    if (estimate === null) {
      notEstimated[group] += 1;
      return;
    }
    const row = byCurrency.get(record.currencyCode) ?? { currencyCode: record.currencyCode, servers: '0.00', domains: '0.00', services: '0.00', total: '0.00' };
    row[group] = addDecimal(row[group], estimate);
    row.total = addDecimal(row.total, estimate);
    byCurrency.set(record.currencyCode, row);
  };
  servers.filter((s) => s.status !== 'cancelled').forEach((s) => addEstimate('servers', s));
  domains.forEach((d) => addEstimate('domains', d));
  services.forEach((s) => addEstimate('services', s));

  return {
    baseCurrency,
    dateFrom: from,
    dateTo: to,
    totals,
    servers: serverRows,
    contractedMonthly: [...byCurrency.values()].sort((a, b) => a.currencyCode.localeCompare(b.currencyCode)),
    notEstimated,
  };
}

module.exports = { summary, monthlyEstimate };
