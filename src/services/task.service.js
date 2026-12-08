'use strict';

/**
 * Tareas (Fase 19, tarea 19.1).
 *
 * Reglas:
 * - Toda tarea es de un proyecto que el actor puede ver (projects.read_all o
 *   responsable/miembro); uno que no puede ver responde 404. No se crean
 *   tareas en proyectos archivados.
 * - Responsable opcional: colaborador activo que sea responsable o miembro
 *   activo del proyecto.
 * - Tablero: cada estado es una columna ordenada por `position`. Crear deja la
 *   tarea al final de su columna; mover (estado + índice) reordena la columna
 *   destino en una transacción. Completar fija `completedAt`; cancelar,
 *   `cancelledAt`; reabrir los limpia.
 * - "Vencida" se calcula: fecha límite pasada y no completada ni cancelada.
 * - Eliminar exige tasks.delete (lo valida la ruta). Todo queda en auditoría.
 */
const { Op } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, Employee, Project, ProjectMember, Task, TimeEntry } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { compareDecimal, divideDecimal, normalizeDecimal } = require('../utils/decimal');
const { CLOSED_TASK_STATUSES, POSITION_STEP } = require('../constants/tasks');
const { resolveScope, applyScope, findVisibleProject } = require('./project-access.service');
const audit = require('./audit.service');
const notifications = require('./notification.service');
const { today, invalid } = require('./finance-document.helpers');

const FIELDS = ['projectId', 'title', 'description', 'status', 'priority', 'assigneeEmployeeId', 'dueDate', 'estimatedHours', 'position', 'completedAt', 'cancelledAt'];
const EDITABLE = ['title', 'description', 'priority', 'assigneeEmployeeId', 'dueDate', 'estimatedHours'];
const PRIORITY_ORDER = "FIELD(`Task`.`priority`, 'urgent', 'high', 'medium', 'low')";
const NOT_FOUND = 'Tarea no encontrada';

const include = [
  { model: Project, as: 'project', attributes: ['id', 'code', 'name', 'archivedAt'] },
  { model: Employee, as: 'assignee', attributes: ['id', 'fullName'] },
];

/** Minutos registrados por tarea: Map(taskId → minutos). */
async function loggedMinutesOf(companyId, taskIds, transaction) {
  if (taskIds.length === 0) return new Map();
  const rows = await TimeEntry.findAll({
    where: { companyId, taskId: taskIds },
    attributes: ['taskId', [sequelize.fn('SUM', sequelize.col('minutes')), 'minutes']],
    group: ['taskId'],
    raw: true,
    transaction,
  });
  return new Map(rows.map((r) => [r.taskId, Number(r.minutes)]));
}

/** ¿Las horas registradas superan las estimadas? (sin estimado → null). */
function overEstimate(estimatedHours, minutes) {
  if (estimatedHours === null || estimatedHours === undefined) return null;
  return compareDecimal(divideDecimal(String(minutes), '60', { aScale: 0, bScale: 0, resultScale: 2 }), estimatedHours) > 0;
}

function serialize(task, day, logged = new Map()) {
  const closed = CLOSED_TASK_STATUSES.includes(task.status);
  const loggedMinutes = logged.get(task.id) ?? 0;
  return {
    id: task.id,
    project: task.project ? { id: task.project.id, code: task.project.code, name: task.project.name } : null,
    title: task.title,
    description: task.description,
    status: task.status,
    priority: task.priority,
    assignee: task.assignee ? { id: task.assignee.id, fullName: task.assignee.fullName } : null,
    dueDate: task.dueDate,
    isOverdue: Boolean(task.dueDate) && !closed && task.dueDate < day,
    estimatedHours: task.estimatedHours,
    loggedMinutes,
    loggedHours: divideDecimal(String(loggedMinutes), '60', { aScale: 0, bScale: 0, resultScale: 2 }),
    overEstimate: overEstimate(task.estimatedHours, loggedMinutes),
    position: task.position,
    completedAt: task.completedAt,
    cancelledAt: task.cancelledAt,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
}

const snapshot = (task) => Object.fromEntries(FIELDS.map((f) => [f, task[f] ?? null]));

/** Aviso al usuario del nuevo responsable (si tiene usuario y no es quien asigna). */
async function notifyAssigned(companyId, task, employeeId, actor, transaction) {
  const userId = await notifications.userOfEmployee(companyId, employeeId, { transaction });
  if (!userId) return;
  const project = await Project.findByPk(task.projectId, { attributes: ['code', 'name'], transaction });
  await notifications.notify(
    companyId,
    [userId],
    { type: 'task.assigned', title: `Te asignaron: ${task.title}`, body: project ? `${project.code} · ${project.name}${task.dueDate ? ` · vence el ${task.dueDate}` : ''}` : null, linkType: 'task', linkId: task.id, actorUserId: actor.userId },
    { transaction }
  );
}

/** Empleado vinculado al usuario (para "mis tareas"). */
async function myEmployeeId(companyId, userId, transaction) {
  const employee = await Employee.findOne({ where: tenantWhere(companyId, { userId, status: 'active' }), attributes: ['id'], transaction });
  return employee?.id ?? null;
}

/** El responsable debe ser colaborador activo y responsable o miembro activo del proyecto. */
async function assertAssignee(companyId, project, employeeId, transaction) {
  if (!employeeId) return;
  const employee = await Employee.findOne({ where: tenantWhere(companyId, { id: employeeId }), transaction });
  if (!employee) throw invalid('assigneeEmployeeId', 'El colaborador no existe en la empresa');
  if (employee.status !== 'active') throw invalid('assigneeEmployeeId', 'El colaborador está inactivo');
  if (project.managerEmployeeId === employee.id) return;
  const member = await ProjectMember.findOne({ where: { companyId, projectId: project.id, employeeId, leftAt: null }, transaction });
  if (!member) throw invalid('assigneeEmployeeId', 'El responsable debe ser miembro del proyecto (agrégalo en su equipo)');
}

/** Tarea visible para el actor (su proyecto debe serlo), opcionalmente bloqueada. */
async function findVisibleTask(companyId, id, access, { transaction, lock = false } = {}) {
  const task = await findInCompany(Task, companyId, id, { transaction, notFoundMessage: NOT_FOUND, ...(lock ? { lock: transaction.LOCK.UPDATE } : {}) });
  try {
    await findVisibleProject(companyId, task.projectId, access, { transaction, attributes: ['id'] });
  } catch (error) {
    if (error.statusCode === 404) throw AppError.notFound(NOT_FOUND);
    throw error;
  }
  return task;
}

async function reload(task, companyId, transaction) {
  await task.reload({ include, transaction });
  return serialize(task, await today(companyId, transaction), await loggedMinutesOf(companyId, [task.id], transaction));
}

/** Fechas de cierre según el estado de destino. */
function closingFields(status, before) {
  return {
    completedAt: status === 'done' ? (before.status === 'done' ? before.completedAt : new Date()) : null,
    cancelledAt: status === 'cancelled' ? (before.status === 'cancelled' ? before.cancelledAt : new Date()) : null,
  };
}

/* ---------------------------------------------------------------------- */

/**
 * Listado de las tareas que el actor puede ver.
 * Filtros: projectId, status (uno o varios), priority, assigneeEmployeeId,
 * mine (las asignadas al colaborador del actor), dueBefore, overdue, search,
 * includeClosed (por defecto se ocultan completadas y canceladas, salvo que
 * se filtre por estado o por proyecto — el tablero las necesita).
 * Orden: con proyecto, por estado y posición (tablero); sin él, por fecha límite.
 */
async function list(companyId, filters, access) {
  const { page, limit, offset } = getPagination(filters);
  const day = await today(companyId);
  const scope = await resolveScope(companyId, access);
  const where = tenantWhere(companyId);
  if (filters.projectId) where.projectId = filters.projectId;
  if (filters.status?.length) where.status = filters.status;
  else if (!filters.includeClosed && !filters.projectId) where.status = { [Op.notIn]: CLOSED_TASK_STATUSES };
  if (filters.priority) where.priority = filters.priority;
  if (filters.assigneeEmployeeId) where.assigneeEmployeeId = filters.assigneeEmployeeId;
  if (filters.mine) {
    // Sin colaborador vinculado no hay "mis tareas" (no se confunden con las sin asignar).
    const mine = await myEmployeeId(companyId, access.userId);
    if (mine) where.assigneeEmployeeId = mine;
    else where.id = null;
  }
  if (filters.dueBefore || filters.dueAfter) {
    where.dueDate = { ...(filters.dueBefore ? { [Op.lte]: filters.dueBefore } : {}), ...(filters.dueAfter ? { [Op.gte]: filters.dueAfter } : {}) };
  }
  if (filters.overdue) {
    where.dueDate = { [Op.lt]: day };
    where.status = { [Op.notIn]: CLOSED_TASK_STATUSES };
  }
  if (filters.search) where.title = { [Op.like]: `%${filters.search}%` };

  // Las tareas de proyectos archivados solo salen al pedir ese proyecto.
  const projectWhere = applyScope(filters.projectId ? {} : { archivedAt: null }, companyId, scope);
  const order = filters.projectId
    ? [['status', 'ASC'], ['position', 'ASC'], ['createdAt', 'ASC']]
    : [[sequelize.literal('`Task`.`due_date` IS NULL'), 'ASC'], ['dueDate', 'ASC'], [sequelize.literal(PRIORITY_ORDER), 'ASC'], ['createdAt', 'ASC']];

  const { rows, count } = await Task.findAndCountAll({
    where,
    include: [{ ...include[0], where: projectWhere, required: true }, include[1]],
    order,
    limit,
    offset,
    distinct: true,
  });
  const logged = await loggedMinutesOf(companyId, rows.map((t) => t.id));
  return { rows: rows.map((t) => serialize(t, day, logged)), meta: buildPaginationMeta({ total: count, page, limit }) };
}

async function getById(companyId, id, access) {
  const task = await findVisibleTask(companyId, id, access);
  return reload(task, companyId);
}

async function create(companyId, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const project = await findVisibleProject(companyId, data.projectId, actor, { transaction });
    if (project.archivedAt) throw AppError.conflict('El proyecto está archivado: desarchívalo antes de crear tareas');
    await assertAssignee(companyId, project, data.assigneeEmployeeId, transaction);

    const status = data.status ?? 'pending';
    const last = await Task.max('position', { where: { companyId, projectId: project.id, status }, transaction });
    const values = {
      projectId: project.id,
      title: data.title,
      description: data.description ?? null,
      status,
      priority: data.priority ?? 'medium',
      assigneeEmployeeId: data.assigneeEmployeeId ?? null,
      dueDate: data.dueDate ?? null,
      estimatedHours: data.estimatedHours ? normalizeDecimal(data.estimatedHours, 2) : null,
      position: (last ?? 0) + POSITION_STEP,
      ...closingFields(status, { status: null }),
      createdByUserId: actor.userId ?? null,
    };
    const task = await Task.create({ companyId, ...values }, { transaction });
    await audit.record({ ...actor, action: 'task.created', entityType: 'task', entityId: task.id, newValues: snapshot(task) }, transaction);
    if (task.assigneeEmployeeId) await notifyAssigned(companyId, task, task.assigneeEmployeeId, actor, transaction);
    return reload(task, companyId, transaction);
  });
}

async function update(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const task = await findVisibleTask(companyId, id, actor, { transaction, lock: true });
    const before = snapshot(task);
    const incoming = { ...data };
    if (incoming.estimatedHours) incoming.estimatedHours = normalizeDecimal(incoming.estimatedHours, 2);
    const changes = Object.fromEntries(
      EDITABLE.filter((f) => incoming[f] !== undefined)
        .map((f) => [f, incoming[f] ?? null])
        .filter(([f, value]) => (f === 'estimatedHours' && value !== null && before[f] !== null ? compareDecimal(value, before[f]) !== 0 : value !== before[f]))
    );
    if ('assigneeEmployeeId' in changes) {
      const project = await Project.findByPk(task.projectId, { transaction });
      await assertAssignee(companyId, project, changes.assigneeEmployeeId, transaction);
    }
    const diff = audit.diffValues(before, { ...before, ...changes }, Object.keys(changes));
    if (diff) {
      await task.update(changes, { transaction });
      await audit.record({ ...actor, action: 'task.updated', entityType: 'task', entityId: task.id, ...diff }, transaction);
      if (changes.assigneeEmployeeId) await notifyAssigned(companyId, task, changes.assigneeEmployeeId, actor, transaction);
    }
    return reload(task, companyId, transaction);
  });
}

/**
 * Mover en el tablero: { status, index } — la tarea queda en la posición
 * `index` (0 = arriba) de la columna `status` de su proyecto. La columna se
 * reordena completa (pasos de POSITION_STEP) con sus filas bloqueadas.
 */
async function move(companyId, id, { status, index }, actor) {
  return sequelize.transaction(async (transaction) => {
    const task = await findVisibleTask(companyId, id, actor, { transaction, lock: true });
    const before = snapshot(task);
    const column = await Task.findAll({
      where: { companyId, projectId: task.projectId, status, id: { [Op.ne]: task.id } },
      order: [['position', 'ASC'], ['createdAt', 'ASC']],
      lock: transaction.LOCK.UPDATE,
      transaction,
    });
    const target = Math.max(0, Math.min(index ?? column.length, column.length));
    const ordered = [...column.slice(0, target), task, ...column.slice(target)];
    for (const [i, row] of ordered.entries()) {
      const position = (i + 1) * POSITION_STEP;
      if (row.id === task.id) continue;
      if (row.position !== position) await row.update({ position }, { transaction });
    }
    const changes = { status, position: (target + 1) * POSITION_STEP, ...closingFields(status, before) };
    await task.update(changes, { transaction });

    if (before.status !== status) {
      const action = status === 'done' ? 'task.completed' : status === 'cancelled' ? 'task.cancelled' : CLOSED_TASK_STATUSES.includes(before.status) ? 'task.reopened' : 'task.moved';
      await audit.record(
        { ...actor, action, entityType: 'task', entityId: task.id, ...audit.diffValues(before, { ...before, ...changes }, ['status', 'completedAt', 'cancelledAt']) },
        transaction
      );
    }
    return reload(task, companyId, transaction);
  });
}

/** Eliminar (tasks.delete). */
async function remove(companyId, id, actor) {
  return sequelize.transaction(async (transaction) => {
    const task = await findVisibleTask(companyId, id, actor, { transaction, lock: true });
    // Las horas registradas son costo real del proyecto: no se pierden con la tarea.
    const logged = await TimeEntry.count({ where: { companyId, taskId: task.id }, transaction });
    if (logged > 0) throw AppError.conflict(`La tarea tiene ${logged} registro(s) de horas: cancélala en lugar de eliminarla`);
    const oldValues = snapshot(task);
    await task.destroy({ transaction });
    await audit.record({ ...actor, action: 'task.deleted', entityType: 'task', entityId: task.id, oldValues }, transaction);
  });
}

module.exports = { list, getById, create, update, move, remove, findVisibleTask, myEmployeeId };
