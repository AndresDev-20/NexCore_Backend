'use strict';

/**
 * Rentabilidad gerencial por proyecto en consultas agrupadas (Fase 27, tarea
 * 27.3; desde la Fase 32, tarea 32.2, en base a lo COBRADO y lo PAGADO).
 * Las mismas reglas que la ficha del proyecto (finance-summary.projectSummary),
 * en moneda base, sin IVA (cash-profit.service):
 * - cobrado: lo aplicado de los pagos de clientes a las cuentas por cobrar del
 *   proyecto (también sus cuotas de venta), por fecha del pago;
 * - costos directos: lo pagado de las cuentas por pagar del proyecto;
 * - servidores: lo pagado de cada cuenta de un servidor × el porcentaje del
 *   proyecto en el reparto vigente en la fecha de emisión de esa cuenta;
 * - horas: costo congelado de las horas registradas (fecha de trabajo).
 * Utilidad = cobrado − (directos + servidores + horas). `invoiced` (lo
 * facturado por fecha de emisión) se informa aparte.
 *
 * Sin período es lo acumulado (dashboard y ficha); con período, cada cifra por
 * su fecha.
 */
const { QueryTypes } = require('sequelize');
const { sequelize } = require('../api/models');
const { addDecimal, compareDecimal, divideDecimal, normalizeDecimal, subtractDecimal } = require('../utils/decimal');
const cashProfit = require('./cash-profit.service');

const ISSUED = "('issued', 'partially_paid', 'paid')";

const money = (value) => normalizeDecimal(value ?? '0', 2);
const select = (sql, replacements) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });

/** Utilidad ÷ cobrado con 4 decimales, o null si no se cobró nada. */
const ratio = (part, whole) => (compareDecimal(whole, '0') > 0 ? divideDecimal(part, whole, { resultScale: 4 }) : null);

/** ¿Tiene facturación, cobros o costos? */
const hasActivity = (row) =>
  compareDecimal(row.invoiced, '0') !== 0 || compareDecimal(row.collected ?? '0', '0') !== 0 || compareDecimal(row.totalCosts, '0') !== 0;

/**
 * Cifras de todos los proyectos de la empresa (incluidos los archivados: el
 * llamador decide). range: { from, to } opcional.
 */
async function projectFigures(companyId, range = null) {
  const replacements = { companyId, from: range?.from ?? null, to: range?.to ?? null };
  const within = (column) => (range ? ` AND ${column} BETWEEN :from AND :to` : '');
  const cashRange = range ? { from: range.from, to: range.to } : null;
  const [projects, invoiced, collected, direct, servers, labor, buyers] = await Promise.all([
    select(
      `SELECT p.id, p.code, p.name, p.status, p.archived_at IS NOT NULL AS archived
         FROM projects p WHERE p.company_id = :companyId`,
      replacements
    ),
    select(
      `SELECT project_id AS projectId, SUM(ROUND(subtotal * exchange_rate, 2)) AS amount
         FROM receivables WHERE company_id = :companyId AND project_id IS NOT NULL AND status IN ${ISSUED}${within('issue_date')}
        GROUP BY project_id`,
      replacements
    ),
    cashProfit.netBy(companyId, 'income', 'project_id', cashRange),
    cashProfit.netBy(companyId, 'expense', 'project_id', cashRange),
    cashProfit.serverShareByProject(companyId, cashRange),
    select(
      `SELECT project_id AS projectId, SUM(cost_amount) AS amount
         FROM time_entries WHERE company_id = :companyId${within('work_date')}
        GROUP BY project_id`,
      replacements
    ),
    require('./project-buyers.service').buyersByProject(companyId),
  ]);
  const amounts = (rows) => new Map(rows.map((r) => [r.projectId, money(r.amount)]));
  const [inv, lab] = [invoiced, labor].map(amounts);

  return projects.map((p) => {
    const costs = { direct: direct.get(p.id) ?? '0.00', servers: servers.get(p.id) ?? '0.00', labor: lab.get(p.id) ?? '0.00' };
    const totalCosts = addDecimal(addDecimal(costs.direct, costs.servers), costs.labor);
    const collectedAmount = collected.get(p.id) ?? '0.00';
    const margin = subtractDecimal(collectedAmount, totalCosts);
    const clients = buyers.get(p.id) ?? [];
    return {
      id: p.id,
      code: p.code,
      name: p.name,
      status: p.status,
      // Compradores con venta vigente (Fase 32); clientId solo si hay uno.
      clients,
      clientId: clients.length === 1 ? clients[0].id : null,
      archived: Boolean(Number(p.archived)),
      invoiced: inv.get(p.id) ?? '0.00',
      collected: collectedAmount,
      costs,
      totalCosts,
      margin,
      marginRatio: ratio(margin, collectedAmount),
    };
  });
}

module.exports = { projectFigures, hasActivity, ratio };
