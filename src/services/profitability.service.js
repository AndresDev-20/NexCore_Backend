'use strict';

/**
 * Rentabilidad gerencial por proyecto en consultas agrupadas (Fase 27, tarea
 * 27.3; extraído del dashboard de la 25.3). Las mismas reglas que la ficha del
 * proyecto (finance-summary.projectSummary), en moneda base a la tasa de emisión:
 * - facturado: subtotal de las cuentas por cobrar emitidas con el proyecto;
 * - costos directos: subtotal de las cuentas por pagar emitidas con el proyecto;
 * - servidores: cada cuenta por pagar de un servidor × el porcentaje del
 *   proyecto en el reparto vigente en su fecha de emisión;
 * - horas: costo congelado de las horas registradas.
 * Margen = facturado − (directos + servidores + horas), sin IVA.
 *
 * Sin período es lo acumulado (dashboard y ficha); con período, cada cifra por
 * su fecha: emisión de las cuentas y fecha de trabajo de las horas.
 */
const { QueryTypes } = require('sequelize');
const { sequelize } = require('../api/models');
const { addDecimal, compareDecimal, divideDecimal, normalizeDecimal, subtractDecimal } = require('../utils/decimal');

const ISSUED = "('issued', 'partially_paid', 'paid')";

const money = (value) => normalizeDecimal(value ?? '0', 2);
const select = (sql, replacements) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });

/** Utilidad ÷ facturado con 4 decimales, o null sin facturación. */
const ratio = (part, whole) => (compareDecimal(whole, '0') > 0 ? divideDecimal(part, whole, { resultScale: 4 }) : null);

/** ¿Tiene facturación o costos? */
const hasActivity = (row) => compareDecimal(row.invoiced, '0') !== 0 || compareDecimal(row.totalCosts, '0') !== 0;

/**
 * Cifras de todos los proyectos de la empresa (incluidos los archivados: el
 * llamador decide). range: { from, to } opcional.
 */
async function projectFigures(companyId, range = null) {
  const replacements = { companyId, from: range?.from ?? null, to: range?.to ?? null };
  const within = (column) => (range ? ` AND ${column} BETWEEN :from AND :to` : '');
  const [projects, invoiced, direct, servers, labor] = await Promise.all([
    select(
      `SELECT p.id, p.code, p.name, p.status, p.client_id AS clientId, p.archived_at IS NOT NULL AS archived
         FROM projects p WHERE p.company_id = :companyId`,
      replacements
    ),
    select(
      `SELECT project_id AS projectId, SUM(ROUND(subtotal * exchange_rate, 2)) AS amount
         FROM receivables WHERE company_id = :companyId AND project_id IS NOT NULL AND status IN ${ISSUED}${within('issue_date')}
        GROUP BY project_id`,
      replacements
    ),
    select(
      `SELECT project_id AS projectId, SUM(ROUND(subtotal * exchange_rate, 2)) AS amount
         FROM payables WHERE company_id = :companyId AND project_id IS NOT NULL AND status IN ${ISSUED}${within('issue_date')}
        GROUP BY project_id`,
      replacements
    ),
    select(
      `SELECT sp.project_id AS projectId, SUM(ROUND(ROUND(b.subtotal * b.exchange_rate, 2) * sp.allocation_pct / 100, 2)) AS amount
         FROM payables b
         JOIN server_projects sp ON sp.company_id = b.company_id AND sp.server_id = b.server_id
                                AND sp.valid_from <= b.issue_date AND (sp.valid_to IS NULL OR sp.valid_to >= b.issue_date)
        WHERE b.company_id = :companyId AND b.status IN ${ISSUED}${within('b.issue_date')}
        GROUP BY sp.project_id`,
      replacements
    ),
    select(
      `SELECT project_id AS projectId, SUM(cost_amount) AS amount
         FROM time_entries WHERE company_id = :companyId${within('work_date')}
        GROUP BY project_id`,
      replacements
    ),
  ]);
  const amounts = (rows) => new Map(rows.map((r) => [r.projectId, money(r.amount)]));
  const [inv, dir, srv, lab] = [invoiced, direct, servers, labor].map(amounts);

  return projects.map((p) => {
    const costs = { direct: dir.get(p.id) ?? '0.00', servers: srv.get(p.id) ?? '0.00', labor: lab.get(p.id) ?? '0.00' };
    const totalCosts = addDecimal(addDecimal(costs.direct, costs.servers), costs.labor);
    const invoicedAmount = inv.get(p.id) ?? '0.00';
    const margin = subtractDecimal(invoicedAmount, totalCosts);
    return {
      id: p.id,
      code: p.code,
      name: p.name,
      status: p.status,
      clientId: p.clientId,
      archived: Boolean(Number(p.archived)),
      invoiced: invoicedAmount,
      costs,
      totalCosts,
      margin,
      marginRatio: ratio(margin, invoicedAmount),
    };
  });
}

module.exports = { projectFigures, hasActivity, ratio };
