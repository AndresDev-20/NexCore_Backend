'use strict';

/**
 * Reportes de rentabilidad, infraestructura y servicios recurrentes (Fase 27,
 * tarea 27.3). Solo leen y reutilizan los cálculos de sus módulos:
 * - rentabilidad: profitability.projectFigures (las reglas de la ficha del proyecto);
 * - infraestructura: infrastructure-costs.summary (costo real y su reparto);
 * - recurrentes: los servicios vigentes y su importe mensual (como el MRR).
 */
const { Op, QueryTypes } = require('sequelize');
const { sequelize, RecurringService, Contract, Client } = require('../api/models');
const { tenantWhere } = require('../utils/tenant');
const { addDecimal, compareDecimal, multiplyDecimal, normalizeDecimal, subtractDecimal } = require('../utils/decimal');
const profitability = require('./profitability.service');
const infrastructureCosts = require('./infrastructure-costs.service');
const exchangeRates = require('./exchange-rate.service');
const { monthlyAmount, nextBillingDateOf } = require('./recurring-service.service');

const ISSUED = "('issued', 'partially_paid', 'paid')";
const money = (value) => normalizeDecimal(value ?? '0', 2);
const select = (sql, replacements) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });
const sum = (rows, key) => rows.reduce((acc, r) => addDecimal(acc, r[key]), '0.00');

const PROJECT_STATUSES = {
  idea: 'Idea',
  quotation: 'Cotización',
  approved: 'Aprobado',
  development: 'Desarrollo',
  testing: 'Pruebas',
  production: 'Producción',
  maintenance: 'Mantenimiento',
  suspended: 'Suspendido',
  finished: 'Finalizado',
  cancelled: 'Cancelado',
};

const CYCLES = { monthly: 'Mensual', quarterly: 'Trimestral', semiannual: 'Semestral', annual: 'Anual' };

const PROFIT_COLUMNS = [
  { key: 'invoiced', label: 'Facturado (sin IVA)', type: 'money' },
  { key: 'direct', label: 'Costos directos', type: 'money' },
  { key: 'servers', label: 'Servidores', type: 'money' },
  { key: 'labor', label: 'Horas del equipo', type: 'money' },
  { key: 'totalCosts', label: 'Costos totales', type: 'money' },
  { key: 'margin', label: 'Utilidad', type: 'money' },
  { key: 'marginRatio', label: 'Margen', type: 'percent' },
];

/** Totales de columnas de rentabilidad (el margen se recalcula sobre los totales, no se promedia). */
function profitTotals(rows, extra = {}) {
  const totals = { ...extra };
  for (const key of ['invoiced', 'direct', 'servers', 'labor', 'totalCosts', 'margin']) totals[key] = sum(rows, key);
  totals.marginRatio = profitability.ratio(totals.margin, totals.invoiced);
  return totals;
}

const byMarginDesc = (a, b) => compareDecimal(b.margin, a.margin) || a.group.localeCompare(b.group);

const PROFIT_NOTES = [
  'Utilidad = facturado − (costos directos + parte de los servidores + horas del equipo), sin IVA, en moneda base a la tasa de emisión. Las mismas reglas que la ficha del proyecto.',
  'Cada cifra cuenta por su fecha: emisión de las cuentas y fecha de trabajo de las horas. Los gastos generales de Nexoon (sin proyecto) no se reparten.',
];

/* ------------------------- rentabilidad por proyecto ------------------------- */

async function clientNames(companyId, ids) {
  const keys = [...new Set(ids.filter(Boolean))];
  if (!keys.length) return new Map();
  const rows = await select('SELECT id, name FROM clients WHERE company_id = :companyId AND id IN (:keys)', { companyId, keys });
  return new Map(rows.map((r) => [r.id, r.name]));
}

const flatten = (p) => ({ invoiced: p.invoiced, direct: p.costs.direct, servers: p.costs.servers, labor: p.costs.labor, totalCosts: p.totalCosts, margin: p.margin, marginRatio: p.marginRatio });

const projectProfitability = {
  key: 'project-profitability',
  title: 'Rentabilidad por proyecto',
  description: 'Facturado, costos (directos, servidores y horas) y utilidad de cada proyecto en el período.',
  category: 'financial',
  permission: ['reports.financial', 'projects.financial'],
  filters: ['dateFrom', 'dateTo', 'clientId', 'projectId'],
  async run(companyId, filters) {
    let projects = (await profitability.projectFigures(companyId, { from: filters.dateFrom, to: filters.dateTo })).filter(profitability.hasActivity);
    if (filters.clientId) projects = projects.filter((p) => p.clientId === filters.clientId);
    if (filters.projectId) projects = projects.filter((p) => p.id === filters.projectId);
    const names = await clientNames(companyId, projects.map((p) => p.clientId));
    const rows = projects
      .map((p) => ({
        id: p.id,
        group: `${p.code} · ${p.name}`,
        client: names.get(p.clientId) ?? 'Sin cliente',
        status: `${PROJECT_STATUSES[p.status] ?? p.status}${p.archived ? ' (archivado)' : ''}`,
        ...flatten(p),
      }))
      .sort(byMarginDesc);
    return {
      columns: [
        { key: 'group', label: 'Proyecto', type: 'text' },
        { key: 'client', label: 'Cliente', type: 'text' },
        { key: 'status', label: 'Estado', type: 'text' },
        ...PROFIT_COLUMNS,
      ],
      rows,
      totals: profitTotals(rows, { group: 'Total' }),
      notes: [...PROFIT_NOTES, 'Solo aparecen los proyectos con facturación o costos en el período (también los archivados).'],
    };
  },
};

/* -------------------------- rentabilidad por cliente -------------------------- */

const clientProfitability = {
  key: 'client-profitability',
  title: 'Rentabilidad por cliente',
  description: 'Lo facturado a cada cliente frente a los costos de sus proyectos en el período.',
  category: 'financial',
  permission: ['reports.financial', 'projects.financial'],
  filters: ['dateFrom', 'dateTo', 'clientId'],
  async run(companyId, filters) {
    const [projects, invoicedRows] = await Promise.all([
      profitability.projectFigures(companyId, { from: filters.dateFrom, to: filters.dateTo }),
      // Todo lo facturado al cliente, tenga o no proyecto.
      select(
        `SELECT client_id AS clientId, SUM(ROUND(subtotal * exchange_rate, 2)) AS amount
           FROM receivables
          WHERE company_id = :companyId AND status IN ${ISSUED} AND issue_date BETWEEN :from AND :to
          GROUP BY client_id`,
        { companyId, from: filters.dateFrom, to: filters.dateTo }
      ),
    ]);

    const rowsById = new Map();
    const row = (clientId) => {
      const key = clientId ?? 'none';
      if (!rowsById.has(key)) {
        rowsById.set(key, { id: clientId, projects: 0, invoiced: '0.00', direct: '0.00', servers: '0.00', labor: '0.00', totalCosts: '0.00' });
      }
      return rowsById.get(key);
    };
    for (const r of invoicedRows) row(r.clientId).invoiced = money(r.amount);
    for (const p of projects.filter(profitability.hasActivity)) {
      const target = row(p.clientId);
      target.projects += 1;
      target.direct = addDecimal(target.direct, p.costs.direct);
      target.servers = addDecimal(target.servers, p.costs.servers);
      target.labor = addDecimal(target.labor, p.costs.labor);
      target.totalCosts = addDecimal(target.totalCosts, p.totalCosts);
    }

    const names = await clientNames(companyId, [...rowsById.values()].map((r) => r.id));
    let rows = [...rowsById.values()].map((r) => {
      const margin = subtractDecimal(r.invoiced, r.totalCosts);
      return { ...r, group: r.id ? names.get(r.id) ?? 'Cliente' : 'Sin cliente', margin, marginRatio: profitability.ratio(margin, r.invoiced) };
    });
    if (filters.clientId) rows = rows.filter((r) => r.id === filters.clientId);
    rows.sort(byMarginDesc);

    return {
      columns: [
        { key: 'group', label: 'Cliente', type: 'text' },
        { key: 'projects', label: 'Proyectos con movimiento', type: 'number' },
        ...PROFIT_COLUMNS,
      ],
      rows,
      totals: profitTotals(rows, { group: 'Total', projects: rows.reduce((n, r) => n + r.projects, 0) }),
      notes: [
        'Facturado: todo lo facturado al cliente en el período, con o sin proyecto. Costos: los de sus proyectos (directos, parte de los servidores y horas).',
        ...PROFIT_NOTES.slice(1),
        '«Sin cliente» reúne los costos de proyectos internos o sin cliente asignado.',
      ],
    };
  },
};

/* --------------------------- costos de infraestructura --------------------------- */

/** Reparto de las cuentas de servidores del período entre proyectos (vigente en cada fecha de emisión). */
function serverShareByProject(companyId, filters) {
  return select(
    `SELECT sp.project_id AS projectId, CONCAT(p.code, ' · ', p.name) AS label, COUNT(DISTINCT b.server_id) AS servers,
            SUM(ROUND(ROUND(b.subtotal * b.exchange_rate, 2) * sp.allocation_pct / 100, 2)) AS amount
       FROM payables b
       JOIN server_projects sp ON sp.company_id = b.company_id AND sp.server_id = b.server_id
                              AND sp.valid_from <= b.issue_date AND (sp.valid_to IS NULL OR sp.valid_to >= b.issue_date)
       JOIN projects p ON p.id = sp.project_id
      WHERE b.company_id = :companyId AND b.server_id IS NOT NULL AND b.status IN ${ISSUED} AND b.issue_date BETWEEN :from AND :to
      GROUP BY sp.project_id, p.code, p.name`,
    { companyId, from: filters.dateFrom, to: filters.dateTo }
  );
}

const infrastructureCostsReport = {
  key: 'infrastructure-costs',
  title: 'Costos de infraestructura',
  description: 'Costo real de cada servidor en el período y su reparto entre proyectos y costo general.',
  category: 'financial',
  permission: ['reports.financial', 'infrastructure.financial'],
  filters: ['dateFrom', 'dateTo', 'groupBy'],
  groupBy: {
    default: 'server',
    options: [
      { value: 'server', label: 'Servidor' },
      { value: 'project', label: 'Proyecto' },
    ],
  },
  async run(companyId, filters) {
    const summary = await infrastructureCosts.summary(companyId, { dateFrom: filters.dateFrom, dateTo: filters.dateTo });
    const notes = [
      'Costo real: cuentas por pagar emitidas de cada servidor en el período (sin IVA, moneda base a la tasa de emisión), repartidas con el porcentaje vigente en la fecha de cada factura. Lo no asignado es costo general de Nexoon.',
    ];
    if (filters.groupBy === 'project') {
      const shares = await serverShareByProject(companyId, filters);
      const rows = shares
        .map((s) => ({ id: s.projectId, group: s.label, servers: Number(s.servers), amount: money(s.amount) }))
        .sort((a, b) => compareDecimal(b.amount, a.amount) || a.group.localeCompare(b.group));
      if (compareDecimal(summary.totals.general, '0') !== 0) rows.push({ id: null, group: 'Sin asignar (costo general)', servers: null, amount: summary.totals.general });
      return {
        columns: [
          { key: 'group', label: 'Proyecto', type: 'text' },
          { key: 'servers', label: 'Servidores', type: 'number' },
          { key: 'amount', label: 'Costo asignado', type: 'money' },
        ],
        rows,
        totals: { group: 'Total', amount: summary.totals.real },
        notes,
      };
    }
    const rows = summary.servers
      .filter((s) => s.real.documents > 0 || s.status !== 'cancelled')
      .map((s) => ({
        id: s.id,
        group: s.name,
        documents: s.real.documents,
        real: s.real.subtotal,
        allocated: s.real.allocatedToProjects,
        general: s.real.general,
        contractedMonthly: s.contracted?.monthlyEstimate ?? null,
        contractCurrency: s.contracted?.currencyCode ?? null,
      }));
    return {
      columns: [
        { key: 'group', label: 'Servidor', type: 'text' },
        { key: 'documents', label: 'Cuentas por pagar', type: 'number' },
        { key: 'real', label: 'Costo real', type: 'money' },
        { key: 'allocated', label: 'Asignado a proyectos', type: 'money' },
        { key: 'general', label: 'Costo general', type: 'money' },
        { key: 'contractedMonthly', label: 'Contratado por mes', type: 'money', currencyKey: 'contractCurrency' },
      ],
      rows,
      totals: { group: 'Total', documents: summary.totals.documents, real: summary.totals.real, allocated: summary.totals.allocatedToProjects, general: summary.totals.general },
      notes: [...notes, 'Contratado por mes: el precio contratado vigente llevado a un mes, en su moneda (no se suma con monedas distintas).'],
    };
  },
};

/* --------------------------- servicios recurrentes --------------------------- */

/** Servicios vigentes hoy (activos, dentro de sus fechas y con el contrato activo), como el MRR. */
function activeServices(companyId, day) {
  return RecurringService.findAll({
    where: tenantWhere(companyId, { status: 'active', startDate: { [Op.lte]: day }, [Op.or]: [{ endDate: null }, { endDate: { [Op.gte]: day } }] }),
    include: [
      {
        model: Contract,
        as: 'contract',
        attributes: ['id', 'code', 'title', 'clientId'],
        where: { status: 'active' },
        required: true,
        include: [{ model: Client, as: 'client', attributes: ['id', 'name'] }],
      },
    ],
    order: [['name', 'ASC']],
  });
}

const recurringServices = {
  key: 'recurring-services',
  title: 'Servicios recurrentes',
  description: 'Servicios vigentes hoy con su importe mensual equivalente (MRR) y su próximo cobro, por servicio o por cliente.',
  category: 'financial',
  permission: ['reports.financial'],
  filters: ['clientId', 'groupBy'],
  groupBy: {
    default: 'service',
    options: [
      { value: 'service', label: 'Servicio' },
      { value: 'client', label: 'Cliente' },
    ],
  },
  async run(companyId, filters, { day }) {
    let services = await activeServices(companyId, day);
    if (filters.clientId) services = services.filter((s) => s.contract.clientId === filters.clientId);

    // Tasa vigente hoy por moneda (como el MRR del dashboard); sin tasa no se suma.
    const rates = new Map();
    const missingRates = [];
    for (const code of [...new Set(services.map((s) => s.currencyCode))]) {
      try {
        const rate = await exchangeRates.getEffectiveRate(companyId, code, day);
        rates.set(code, rate.isBase ? null : rate.rate);
      } catch (error) {
        if (error.code !== 'RATE_NOT_FOUND') throw error;
        missingRates.push(code);
      }
    }
    const toBase = (amount, code) => (missingRates.includes(code) ? null : rates.get(code) ? multiplyDecimal(amount, rates.get(code)) : money(amount));

    const items = services.map((s) => {
      const mrr = monthlyAmount(s);
      return {
        id: s.id,
        group: s.name,
        client: s.contract.client?.name ?? '—',
        clientId: s.contract.clientId,
        contract: `${s.contract.code} · ${s.contract.title}`,
        billingCycle: CYCLES[s.billingCycle] ?? s.billingCycle,
        currencyCode: s.currencyCode,
        subtotal: money(s.subtotal),
        mrr,
        mrrBase: toBase(mrr, s.currencyCode),
        nextBillingDate: s.nextBillingDate ?? nextBillingDateOf(s),
      };
    });
    const notes = [
      'Servicios activos hoy, dentro de sus fechas y con el contrato activo (los mismos del MRR). Importe sin IVA; MRR = importe ÷ meses de su periodicidad.',
      'MRR en moneda base a la tasa vigente hoy.',
      'Si el próximo cobro ya pasó, ese período está pendiente de generar en Contratos → Cobros recurrentes.',
    ];
    if (missingRates.length) notes.push(`Sin tasa de cambio para ${missingRates.join(', ')}: esos servicios no se suman al total en moneda base.`);
    const totalBase = items.reduce((acc, r) => (r.mrrBase === null ? acc : addDecimal(acc, r.mrrBase)), '0.00');

    if (filters.groupBy === 'client') {
      const byClient = new Map();
      for (const item of items) {
        const row = byClient.get(item.clientId) ?? { id: item.clientId, group: item.client, services: 0, mrrBase: '0.00' };
        row.services += 1;
        if (item.mrrBase !== null) row.mrrBase = addDecimal(row.mrrBase, item.mrrBase);
        byClient.set(item.clientId, row);
      }
      const rows = [...byClient.values()]
        .map((r) => ({ ...r, arrBase: multiplyDecimal(r.mrrBase, '12') }))
        .sort((a, b) => compareDecimal(b.mrrBase, a.mrrBase) || a.group.localeCompare(b.group));
      return {
        columns: [
          { key: 'group', label: 'Cliente', type: 'text' },
          { key: 'services', label: 'Servicios', type: 'number' },
          { key: 'mrrBase', label: 'MRR', type: 'money' },
          { key: 'arrBase', label: 'ARR', type: 'money' },
        ],
        rows,
        totals: { group: 'Total', services: items.length, mrrBase: totalBase, arrBase: multiplyDecimal(totalBase, '12') },
        notes,
      };
    }

    return {
      columns: [
        { key: 'group', label: 'Servicio', type: 'text' },
        { key: 'client', label: 'Cliente', type: 'text' },
        { key: 'contract', label: 'Contrato', type: 'text' },
        { key: 'billingCycle', label: 'Periodicidad', type: 'text' },
        { key: 'subtotal', label: 'Importe por período', type: 'money', currencyKey: 'currencyCode' },
        { key: 'mrr', label: 'Mensual equivalente', type: 'money', currencyKey: 'currencyCode' },
        { key: 'mrrBase', label: 'MRR en moneda base', type: 'money' },
        { key: 'nextBillingDate', label: 'Próximo cobro', type: 'date' },
      ],
      rows: items.map(({ clientId, ...r }) => r),
      totals: { group: 'Total', mrrBase: totalBase },
      notes,
    };
  },
};

module.exports = { projectProfitability, clientProfitability, infrastructureCostsReport, recurringServices };
