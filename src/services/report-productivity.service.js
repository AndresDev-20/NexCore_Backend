'use strict';

/**
 * Productividad (Fase 27, tarea 27.4): horas registradas por colaborador,
 * proyecto o mes, facturables y no facturables, y tareas completadas. Solo lee.
 *
 * Permisos: reports.read + team.read (el reporte muestra lo que trabaja cada
 * persona). El costo de las horas solo con team.costs (el mismo permiso que lo
 * protege en Equipo y en Horas). Sin projects.read_all, solo los proyectos en
 * los que el usuario participa.
 *
 * - Horas: minutos registrados ÷ 60 (dos decimales), por fecha de trabajo.
 * - Costo: monto congelado de cada registro (costo por hora del día que se
 *   registró). Las horas de colaboradores sin costo por hora se informan aparte.
 * - Tareas completadas: estado «completada» con fecha de cierre en el período,
 *   del colaborador asignado.
 */
const { QueryTypes } = require('sequelize');
const { sequelize, Project } = require('../api/models');
const { tenantWhere } = require('../utils/tenant');
const { addDecimal, compareDecimal, divideDecimal, normalizeDecimal } = require('../utils/decimal');
const { resolveScope, applyScope } = require('./project-access.service');
const { monthsBetween } = require('./report-finance.service');
const { addDays, offsetMinutes, startOfDayIn } = require('../utils/dates');

const money = (value) => normalizeDecimal(value ?? '0', 2);
const select = (sql, replacements) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });
/** Instante → 'AAAA-MM-DD HH:MM:SS' en UTC (la zona de la sesión de MySQL). */
const sqlUtc = (instant) => instant.toISOString().slice(0, 19).replace('T', ' ');
const hours = (minutes) => divideDecimal(String(minutes), '60', { aScale: 0, bScale: 0, resultScale: 2 });

const GROUPS = {
  employee: { entry: 'te.employee_id', task: 't.assignee_employee_id', label: 'Colaborador', empty: 'Sin colaborador' },
  project: { entry: 'te.project_id', task: 't.project_id', label: 'Proyecto', empty: 'Sin proyecto' },
  // completed_at es un instante (UTC): se lleva a la hora de la empresa antes de tomar el mes.
  month: { entry: "DATE_FORMAT(te.work_date, '%Y-%m')", task: "DATE_FORMAT(DATE_ADD(t.completed_at, INTERVAL :offset MINUTE), '%Y-%m')", label: 'Mes', empty: '' },
};

/** Proyectos visibles para el usuario, o null si ve todos. */
async function visibleProjectIds(companyId, access) {
  const scope = await resolveScope(companyId, { canSeeAll: access.canSeeAll, userId: access.userId });
  if (!scope) return null;
  const projects = await Project.findAll({ where: applyScope(tenantWhere(companyId, {}), companyId, scope), attributes: ['id'], raw: true });
  return projects.map((p) => p.id);
}

async function labels(groupBy, companyId, keys) {
  const ids = keys.filter(Boolean);
  if (!ids.length || groupBy === 'month') return new Map();
  const sql =
    groupBy === 'employee'
      ? 'SELECT id, full_name AS label FROM employees WHERE company_id = :companyId AND id IN (:ids)'
      : "SELECT id, CONCAT(code, ' · ', name) AS label FROM projects WHERE company_id = :companyId AND id IN (:ids)";
  const rows = await select(sql, { companyId, ids });
  return new Map(rows.map((r) => [r.id, r.label]));
}

async function run(companyId, filters, { access, can, timezone }) {
  const group = GROUPS[filters.groupBy];
  const withCosts = can('team.costs');
  const projectIds = await visibleProjectIds(companyId, { canSeeAll: can('projects.read_all'), userId: access.userId });
  if (projectIds && !projectIds.length) projectIds.push('00000000-0000-0000-0000-000000000000'); // no ve ningún proyecto

  const replacements = {
    companyId,
    from: filters.dateFrom,
    to: filters.dateTo,
    projectId: filters.projectId ?? null,
    employeeId: filters.employeeId ?? null,
    projectIds,
    // Días de la empresa como instantes, para comparar con completed_at.
    // Como texto UTC: en consultas crudas Sequelize escribiría un Date con la hora del equipo, no la de la base.
    fromInstant: sqlUtc(startOfDayIn(filters.dateFrom, timezone)),
    toInstant: sqlUtc(startOfDayIn(addDays(filters.dateTo, 1), timezone)),
    offset: offsetMinutes(timezone),
  };
  const entryWhere = ['te.company_id = :companyId', 'te.work_date BETWEEN :from AND :to'];
  const taskWhere = ['t.company_id = :companyId', "t.status = 'done'", 't.completed_at >= :fromInstant', 't.completed_at < :toInstant'];
  if (filters.projectId) {
    entryWhere.push('te.project_id = :projectId');
    taskWhere.push('t.project_id = :projectId');
  }
  if (filters.employeeId) {
    entryWhere.push('te.employee_id = :employeeId');
    taskWhere.push('t.assignee_employee_id = :employeeId');
  }
  if (projectIds) {
    entryWhere.push('te.project_id IN (:projectIds)');
    taskWhere.push('t.project_id IN (:projectIds)');
  }

  const [entries, tasks] = await Promise.all([
    select(
      `SELECT ${group.entry} AS groupKey, COUNT(*) AS entries,
              SUM(te.minutes) AS minutes,
              SUM(CASE WHEN te.billable THEN te.minutes ELSE 0 END) AS billableMinutes,
              SUM(CASE WHEN te.hourly_cost IS NULL THEN te.minutes ELSE 0 END) AS minutesWithoutCost,
              SUM(te.cost_amount) AS cost
         FROM time_entries te
        WHERE ${entryWhere.join(' AND ')}
        GROUP BY groupKey`,
      replacements
    ),
    select(`SELECT ${group.task} AS groupKey, COUNT(*) AS completed FROM tasks t WHERE ${taskWhere.join(' AND ')} GROUP BY groupKey`, replacements),
  ]);

  const byKey = new Map();
  const row = (key) => {
    if (!byKey.has(key)) byKey.set(key, { id: key, entries: 0, minutes: 0, billableMinutes: 0, minutesWithoutCost: 0, cost: '0.00', tasksCompleted: 0 });
    return byKey.get(key);
  };
  if (filters.groupBy === 'month') monthsBetween(filters.dateFrom, filters.dateTo).forEach(row);
  for (const e of entries) {
    Object.assign(row(e.groupKey), {
      entries: Number(e.entries),
      minutes: Number(e.minutes),
      billableMinutes: Number(e.billableMinutes),
      minutesWithoutCost: Number(e.minutesWithoutCost),
      cost: money(e.cost),
    });
  }
  for (const t of tasks) row(t.groupKey).tasksCompleted = Number(t.completed);

  const names = await labels(filters.groupBy, companyId, [...byKey.keys()]);
  const shape = (r) => {
    const out = {
      id: r.id,
      group: filters.groupBy === 'month' ? r.id : names.get(r.id) ?? group.empty,
      entries: r.entries,
      hours: hours(r.minutes),
      billableHours: hours(r.billableMinutes),
      nonBillableHours: hours(r.minutes - r.billableMinutes),
      billableRatio: r.minutes ? divideDecimal(String(r.billableMinutes), String(r.minutes), { aScale: 0, bScale: 0, resultScale: 4 }) : null,
      tasksCompleted: r.tasksCompleted,
    };
    if (withCosts) Object.assign(out, { cost: r.cost, hoursWithoutCost: hours(r.minutesWithoutCost) });
    return out;
  };
  let rows = [...byKey.values()].map(shape);
  if (filters.groupBy !== 'month') rows = rows.sort((a, b) => compareDecimal(b.hours, a.hours) || a.group.localeCompare(b.group));

  const all = [...byKey.values()];
  const totalMinutes = all.reduce((n, r) => n + r.minutes, 0);
  const totalBillable = all.reduce((n, r) => n + r.billableMinutes, 0);
  const totals = shape({
    id: null,
    entries: all.reduce((n, r) => n + r.entries, 0),
    minutes: totalMinutes,
    billableMinutes: totalBillable,
    minutesWithoutCost: all.reduce((n, r) => n + r.minutesWithoutCost, 0),
    cost: all.reduce((acc, r) => addDecimal(acc, r.cost), '0.00'),
    tasksCompleted: all.reduce((n, r) => n + r.tasksCompleted, 0),
  });
  totals.group = 'Total';
  delete totals.id;

  const columns = [
    { key: 'group', label: group.label, type: filters.groupBy === 'month' ? 'month' : 'text' },
    { key: 'entries', label: 'Registros', type: 'number' },
    { key: 'hours', label: 'Horas', type: 'number' },
    { key: 'billableHours', label: 'Facturables', type: 'number' },
    { key: 'nonBillableHours', label: 'No facturables', type: 'number' },
    { key: 'billableRatio', label: '% facturable', type: 'percent' },
    { key: 'tasksCompleted', label: 'Tareas completadas', type: 'number' },
  ];
  if (withCosts) {
    columns.push({ key: 'cost', label: 'Costo de las horas', type: 'money' }, { key: 'hoursWithoutCost', label: 'Horas sin costo por hora', type: 'number' });
  }

  const notes = [
    'Horas registradas por fecha de trabajo (minutos ÷ 60). Tareas completadas: cerradas en el período, del colaborador asignado.',
    withCosts
      ? 'Costo: el congelado en cada registro (costo por hora vigente al registrarlo), en moneda base. Las horas de colaboradores sin costo por hora no suman costo y se muestran aparte.'
      : 'El costo de las horas solo se muestra con el permiso de costos del equipo.',
  ];
  if (projectIds) notes.push('Solo los proyectos en los que participas.');
  return { columns, rows, totals, notes };
}

const productivity = {
  key: 'productivity',
  title: 'Productividad',
  description: 'Horas registradas (facturables y no facturables) y tareas completadas, por colaborador, proyecto o mes.',
  category: 'operational',
  permission: ['reports.read', 'team.read'],
  filters: ['dateFrom', 'dateTo', 'projectId', 'employeeId', 'groupBy'],
  groupBy: {
    default: 'employee',
    options: [
      { value: 'employee', label: 'Colaborador' },
      { value: 'project', label: 'Proyecto' },
      { value: 'month', label: 'Mes' },
    ],
  },
  run,
};

module.exports = { productivity };
