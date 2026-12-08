'use strict';

/**
 * Registro de horas (Fase 19, tarea 19.3).
 *
 * Reglas:
 * - Quién registra: cada colaborador las suyas (usuario vinculado en Equipo);
 *   las de otro, el responsable del proyecto o quien tiene projects.update.
 *   Las mismas reglas valen para editar y eliminar.
 * - El proyecto debe ser visible para el actor y no estar archivado; la tarea
 *   (opcional) es de ese proyecto. El colaborador está activo y es responsable
 *   o miembro del proyecto en la fecha trabajada.
 * - Fecha no futura; de 1 a 1440 minutos, y no más de 24 horas por
 *   colaborador y día (con el colaborador bloqueado en la transacción).
 * - Costo: el costo por hora del colaborador se CONGELA al registrar; si se
 *   cambian los minutos se recalcula con ese mismo costo. Sin costo por hora,
 *   las horas se cuentan pero el costo queda vacío (no se inventa). Los
 *   costos solo los ve quien tiene team.costs.
 * - Todo queda en auditoría.
 */
const { Op, QueryTypes } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, Employee, Project, ProjectMember, Task, TimeEntry } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { addDecimal, compareDecimal, divideDecimal, multiplyDecimal, normalizeDecimal } = require('../utils/decimal');
const { resolveScope, applyScope, findVisibleProject } = require('./project-access.service');
const { myEmployeeId } = require('./task.service');
const audit = require('./audit.service');
const { today, invalid } = require('./finance-document.helpers');

const FIELDS = ['employeeId', 'projectId', 'taskId', 'workDate', 'minutes', 'description', 'billable', 'hourlyCost', 'costAmount'];
const EDITABLE = ['projectId', 'taskId', 'workDate', 'minutes', 'description', 'billable'];
const NOT_FOUND = 'Registro de horas no encontrado';
const MAX_SUMMARY_DAYS = 731;

const include = [
  { model: Employee, as: 'employee', attributes: ['id', 'fullName'] },
  { model: Project, as: 'project', attributes: ['id', 'code', 'name'] },
  { model: Task, as: 'task', attributes: ['id', 'title'] },
];

/** "1.50" horas a partir de 90 minutos. */
const hoursOf = (minutes) => divideDecimal(String(minutes), '60', { aScale: 0, bScale: 0, resultScale: 2 });

/** minutos × costo por hora / 60, redondeado a 2 decimales (exacto, sin Number). */
const costOf = (minutes, hourlyCost) => (hourlyCost === null || hourlyCost === undefined ? null : divideDecimal(multiplyDecimal(hourlyCost, String(minutes), { bScale: 0 }), '60', { bScale: 0, resultScale: 2 }));

function serialize(entry, { canSeeCosts }) {
  return {
    id: entry.id,
    employee: entry.employee ? { id: entry.employee.id, fullName: entry.employee.fullName } : null,
    project: entry.project ? { id: entry.project.id, code: entry.project.code, name: entry.project.name } : null,
    task: entry.task ? { id: entry.task.id, title: entry.task.title } : null,
    workDate: entry.workDate,
    minutes: entry.minutes,
    hours: hoursOf(entry.minutes),
    description: entry.description,
    billable: entry.billable,
    hasCost: entry.hourlyCost !== null,
    ...(canSeeCosts ? { hourlyCost: entry.hourlyCost, costAmount: entry.costAmount } : {}),
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
}

const snapshot = (entry) => Object.fromEntries(FIELDS.map((f) => [f, entry[f] ?? null]));

/** ¿Puede el actor registrar o cambiar horas de `employeeId` en `project`? */
async function assertCanActFor(companyId, project, employeeId, actor, transaction) {
  const mine = await myEmployeeId(companyId, actor.userId, transaction);
  if (employeeId === mine) return;
  if (actor.canManageProjects) return;
  if (mine && project.managerEmployeeId === mine) return;
  throw AppError.forbidden('Solo puedes registrar tus propias horas (o las de tu equipo si eres responsable del proyecto)');
}

/** El colaborador está activo y es responsable o miembro del proyecto en esa fecha. */
async function assertParticipates(companyId, project, employee, workDate, transaction) {
  if (employee.status !== 'active') throw invalid('employeeId', 'El colaborador está inactivo');
  if (project.managerEmployeeId === employee.id) return;
  const member = await ProjectMember.findOne({
    where: {
      companyId,
      projectId: project.id,
      employeeId: employee.id,
      joinedAt: { [Op.lte]: workDate },
      [Op.or]: [{ leftAt: null }, { leftAt: { [Op.gte]: workDate } }],
    },
    transaction,
  });
  if (!member) throw invalid('employeeId', 'El colaborador no era miembro del proyecto en esa fecha');
}

/** Valida proyecto, tarea, fecha, participación y el tope de 24 h por día. */
async function assertEntry(companyId, values, actor, { excludeId = null, transaction }) {
  const project = await findVisibleProject(companyId, values.projectId, actor, { transaction });
  if (project.archivedAt) throw AppError.conflict('El proyecto está archivado: no recibe horas');
  if (values.taskId) {
    const task = await Task.findOne({ where: tenantWhere(companyId, { id: values.taskId }), transaction });
    if (!task || task.projectId !== project.id) throw invalid('taskId', 'La tarea no es de ese proyecto');
  }
  if (values.workDate > (await today(companyId, transaction))) throw invalid('workDate', 'No se registran horas de días futuros');

  // Bloquea al colaborador: dos registros simultáneos no superan el tope diario.
  const employee = await Employee.findOne({ where: tenantWhere(companyId, { id: values.employeeId }), lock: transaction.LOCK.UPDATE, transaction });
  if (!employee) throw invalid('employeeId', 'El colaborador no existe en la empresa');
  await assertParticipates(companyId, project, employee, values.workDate, transaction);
  await assertCanActFor(companyId, project, employee.id, actor, transaction);

  const others = await TimeEntry.sum('minutes', {
    where: { companyId, employeeId: employee.id, workDate: values.workDate, ...(excludeId ? { id: { [Op.ne]: excludeId } } : {}) },
    transaction,
  });
  if ((others ?? 0) + values.minutes > 1440) {
    throw invalid('minutes', `Ese día ya tiene ${hoursOf(others ?? 0).replace(".", ",")} h registradas: el total no puede pasar de 24 h`);
  }
  return { project, employee };
}

async function reload(entry, actor, transaction) {
  await entry.reload({ include, transaction });
  return serialize(entry, actor);
}

/** Registro visible (su proyecto debe serlo), opcionalmente bloqueado. */
async function findVisibleEntry(companyId, id, actor, transaction) {
  const entry = await findInCompany(TimeEntry, companyId, id, { transaction, lock: transaction?.LOCK.UPDATE, notFoundMessage: NOT_FOUND });
  try {
    await findVisibleProject(companyId, entry.projectId, actor, { transaction, attributes: ['id'] });
  } catch (error) {
    if (error.statusCode === 404) throw AppError.notFound(NOT_FOUND);
    throw error;
  }
  return entry;
}

/* ---------------------------------------------------------------------- */

/**
 * Listado (más reciente primero). Filtros: projectId, employeeId, taskId,
 * mine (las del colaborador del actor), dateFrom, dateTo, billable.
 */
async function list(companyId, filters, actor) {
  const { page, limit, offset } = getPagination(filters);
  const scope = await resolveScope(companyId, actor);
  const where = tenantWhere(companyId);
  for (const f of ['projectId', 'employeeId', 'taskId']) if (filters[f]) where[f] = filters[f];
  if (filters.mine) {
    const mine = await myEmployeeId(companyId, actor.userId);
    if (mine) where.employeeId = mine;
    else where.id = null;
  }
  if (filters.dateFrom || filters.dateTo) {
    where.workDate = { ...(filters.dateFrom ? { [Op.gte]: filters.dateFrom } : {}), ...(filters.dateTo ? { [Op.lte]: filters.dateTo } : {}) };
  }
  if (filters.billable !== undefined) where.billable = filters.billable;

  const { rows, count } = await TimeEntry.findAndCountAll({
    where,
    include: [include[0], { ...include[1], where: applyScope({}, companyId, scope), required: true }, include[2]],
    order: [['workDate', 'DESC'], ['createdAt', 'DESC']],
    limit,
    offset,
    distinct: true,
  });
  return { rows: rows.map((e) => serialize(e, actor)), meta: buildPaginationMeta({ total: count, page, limit }) };
}

async function getById(companyId, id, actor) {
  return reload(await findVisibleEntry(companyId, id, actor), actor);
}

async function create(companyId, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const employeeId = data.employeeId ?? (await myEmployeeId(companyId, actor.userId, transaction));
    if (!employeeId) throw invalid('employeeId', 'Tu usuario no está vinculado a un colaborador: elige de quién son las horas');
    const values = {
      employeeId,
      projectId: data.projectId,
      taskId: data.taskId ?? null,
      workDate: data.workDate ?? (await today(companyId, transaction)),
      minutes: data.minutes,
      description: data.description ?? null,
      billable: data.billable ?? false,
    };
    const { employee } = await assertEntry(companyId, values, actor, { transaction });
    // Costo congelado: el del colaborador hoy.
    values.hourlyCost = employee.hourlyCost === null ? null : normalizeDecimal(employee.hourlyCost, 2);
    values.costAmount = costOf(values.minutes, values.hourlyCost);

    const entry = await TimeEntry.create({ companyId, ...values, createdByUserId: actor.userId ?? null }, { transaction });
    await audit.record({ ...actor, action: 'time_entry.created', entityType: 'time_entry', entityId: entry.id, newValues: snapshot(entry) }, transaction);
    return reload(entry, actor, transaction);
  });
}

async function update(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const entry = await findVisibleEntry(companyId, id, actor, transaction);
    const before = snapshot(entry);
    const changes = Object.fromEntries(EDITABLE.filter((f) => data[f] !== undefined).map((f) => [f, data[f] ?? null]).filter(([f, v]) => v !== before[f]));
    if ('projectId' in changes && !('taskId' in changes) && before.taskId) changes.taskId = null; // la tarea era del proyecto anterior
    if ('billable' in changes && changes.billable === null) changes.billable = false;
    const merged = { ...before, ...changes };
    // Permiso sobre el registro actual y sobre el resultado (otro proyecto u otra fecha).
    await assertCanActFor(companyId, await Project.findByPk(before.projectId, { transaction }), before.employeeId, actor, transaction);
    await assertEntry(companyId, merged, actor, { excludeId: entry.id, transaction });
    if ('minutes' in changes) changes.costAmount = costOf(changes.minutes, before.hourlyCost);

    const diff = audit.diffValues(before, { ...merged, ...changes }, Object.keys(changes));
    if (diff) {
      await entry.update(changes, { transaction });
      await audit.record({ ...actor, action: 'time_entry.updated', entityType: 'time_entry', entityId: entry.id, ...diff }, transaction);
    }
    return reload(entry, actor, transaction);
  });
}

async function remove(companyId, id, actor) {
  return sequelize.transaction(async (transaction) => {
    const entry = await findVisibleEntry(companyId, id, actor, transaction);
    await assertCanActFor(companyId, await Project.findByPk(entry.projectId, { transaction }), entry.employeeId, actor, transaction);
    const oldValues = snapshot(entry);
    await entry.destroy({ transaction });
    await audit.record({ ...actor, action: 'time_entry.deleted', entityType: 'time_entry', entityId: entry.id, oldValues }, transaction);
  });
}

/* ------------------------------- totales ------------------------------- */

const GROUPS = {
  project: { key: 'p.id', label: "CONCAT(p.code, ' · ', p.name)" },
  employee: { key: 'e.id', label: 'e.full_name' },
  month: { key: "DATE_FORMAT(t.work_date, '%Y-%m')", label: "DATE_FORMAT(t.work_date, '%Y-%m')" },
  day: { key: "DATE_FORMAT(t.work_date, '%Y-%m-%d')", label: "DATE_FORMAT(t.work_date, '%Y-%m-%d')" },
  // Estimado vs. real (19.4): las horas sin tarea van en un grupo con id null.
  task: { key: 't.task_id', label: "COALESCE(tk.title, 'Sin tarea')", extra: ', MAX(tk.estimated_hours) AS estimatedHours, MAX(tk.status) AS taskStatus' },
};
const CHRONOLOGICAL = ['month', 'day'];

/**
 * Totales de horas por proyecto, colaborador, tarea, mes o día en un período
 * (por defecto el mes en curso), de los proyectos visibles. `mine` limita a las
 * horas del colaborador del actor ("mis horas"). Costos solo con team.costs;
 * `minutesWithoutCost` = horas de colaboradores sin costo por hora. Agrupado
 * por tarea trae las horas estimadas para comparar con las reales.
 */
async function summary(companyId, filters, actor) {
  const day = await today(companyId);
  const to = filters.dateTo ?? day;
  const from = filters.dateFrom ?? `${to.slice(0, 7)}-01`;
  if (from > to) throw AppError.validation([{ field: 'dateFrom', location: 'query', message: 'La fecha inicial no puede ser posterior a la final' }]);
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > MAX_SUMMARY_DAYS) {
    throw AppError.validation([{ field: 'dateFrom', location: 'query', message: 'El período máximo es de dos años' }]);
  }
  const groupBy = filters.groupBy ?? 'project';
  const group = GROUPS[groupBy];
  const scope = await resolveScope(companyId, actor);
  let employeeId = filters.employeeId ?? null;
  if (filters.mine) {
    const mine = await myEmployeeId(companyId, actor.userId);
    if (!mine) throw AppError.validation([{ field: 'mine', location: 'query', message: 'Tu usuario no está vinculado a un colaborador' }]);
    employeeId = mine;
  }
  const params = { companyId, from, to, projectId: filters.projectId ?? null, employeeId, scopeEmployee: scope?.employeeId ?? null };
  const scopeSql = !scope
    ? ''
    : scope.employeeId
      ? `AND (p.manager_employee_id = :scopeEmployee OR p.id IN (SELECT pm.project_id FROM project_members pm WHERE pm.company_id = :companyId AND pm.employee_id = :scopeEmployee AND pm.left_at IS NULL))`
      : 'AND 1 = 0';

  const rows = await sequelize.query(
    `SELECT ${group.key} AS id, ${group.label} AS label,
            COUNT(*) AS entries, SUM(t.minutes) AS minutes,
            SUM(CASE WHEN t.billable THEN t.minutes ELSE 0 END) AS billableMinutes,
            SUM(t.cost_amount) AS cost,
            SUM(CASE WHEN t.hourly_cost IS NULL THEN t.minutes ELSE 0 END) AS minutesWithoutCost${group.extra ?? ''}
       FROM time_entries t
       JOIN projects p ON p.id = t.project_id
       JOIN employees e ON e.id = t.employee_id
       LEFT JOIN tasks tk ON tk.id = t.task_id
      WHERE t.company_id = :companyId AND t.work_date BETWEEN :from AND :to
        AND (:projectId IS NULL OR t.project_id = :projectId)
        AND (:employeeId IS NULL OR t.employee_id = :employeeId)
        ${scopeSql}
      GROUP BY id, label
      ORDER BY ${CHRONOLOGICAL.includes(groupBy) ? 'id ASC' : 'minutes DESC'}`,
    { replacements: params, type: QueryTypes.SELECT }
  );

  const items = rows.map((r) => ({
    id: r.id,
    label: r.label,
    entries: Number(r.entries),
    minutes: Number(r.minutes),
    hours: hoursOf(Number(r.minutes)),
    billableMinutes: Number(r.billableMinutes),
    minutesWithoutCost: Number(r.minutesWithoutCost),
    ...(groupBy === 'task'
      ? {
          estimatedHours: r.estimatedHours === null ? null : normalizeDecimal(r.estimatedHours, 2),
          taskStatus: r.taskStatus,
          overEstimate: r.estimatedHours === null ? null : compareDecimal(hoursOf(Number(r.minutes)), r.estimatedHours) > 0,
        }
      : {}),
    ...(actor.canSeeCosts ? { cost: normalizeDecimal(r.cost ?? '0', 2) } : {}),
  }));
  const totalMinutes = items.reduce((n, r) => n + r.minutes, 0);
  return {
    dateFrom: from,
    dateTo: to,
    groupBy,
    items,
    totals: {
      entries: items.reduce((n, r) => n + r.entries, 0),
      minutes: totalMinutes,
      hours: hoursOf(totalMinutes),
      billableMinutes: items.reduce((n, r) => n + r.billableMinutes, 0),
      minutesWithoutCost: items.reduce((n, r) => n + r.minutesWithoutCost, 0),
      ...(actor.canSeeCosts ? { cost: items.reduce((sum, r) => addDecimal(sum, r.cost), '0.00') } : {}),
    },
  };
}

module.exports = { list, getById, create, update, remove, summary, hoursOf, costOf };
