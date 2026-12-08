'use strict';

/**
 * Proyectos (Fase 11, tarea 11.1).
 *
 * Reglas:
 * - El código (PRJ-0001) es consecutivo, se asigna al crear y no cambia. Usa el
 *   prefijo de Preferencias vigente en ese momento.
 * - El estado solo cambia con su acción (changeStatus), que guarda el
 *   historial y la auditoría en la misma transacción. Un proyecto no se crea
 *   finalizado ni cancelado; salir de esos estados exige una nota. Al pasar a
 *   producción sin fecha de entrega real se registra la de hoy.
 * - El cliente es opcional (productos propios). Si se indica, debe ser de la
 *   empresa y no estar archivado. La oportunidad debe estar ganada y ser de
 *   ese cliente (si no se indica el cliente, se toma el de la oportunidad).
 * - El responsable es un colaborador activo de la empresa.
 * - El precio de desarrollo (y su moneda) solo se ve o modifica con
 *   `projects.financial`; sin ese permiso no viaja en la respuesta.
 * - No se borran: se archivan (salvo en estados de trabajo activo). Un
 *   proyecto archivado no se modifica.
 * - Visibilidad (project-access.service): quien no puede crear proyectos solo
 *   ve —y opera— aquellos de los que es responsable o miembro activo.
 *
 * `access` / `actor` traen { canSeeFinancial, canSeeAll, userId }.
 */
const { Op, UniqueConstraintError } = require('sequelize');
const AppError = require('../utils/AppError');
const {
  sequelize, Client, CompanySetting, Employee, Opportunity, Project, ProjectMilestone, ProjectStatusHistory,
  ProjectVersion, User,
} = require('../api/models');
const { tenantWhere } = require('../utils/tenant');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { todayIn } = require('../utils/dates');
const { sameDecimal } = require('../utils/decimal');
const { ACTIVE_STATUSES, CLOSED_STATUSES, PROJECT_SEQUENCE, PROJECT_STATUSES } = require('../constants/projects');
const currencyService = require('./currency.service');
const sequenceService = require('./sequence.service');
const audit = require('./audit.service');
const { resolveScope, applyScope, findVisibleProject } = require('./project-access.service');

const FIELDS = [
  'code', 'name', 'description', 'category', 'clientId', 'opportunityId', 'status', 'priority',
  'managerEmployeeId', 'startDate', 'estimatedDeliveryDate', 'actualDeliveryDate', 'technologies',
  'repositoryUrl', 'productionUrl', 'developmentPrice', 'currencyCode',
];
const EDITABLE = [
  'name', 'description', 'category', 'clientId', 'opportunityId', 'priority', 'managerEmployeeId',
  'startDate', 'estimatedDeliveryDate', 'actualDeliveryDate', 'technologies', 'repositoryUrl',
  'productionUrl', 'developmentPrice', 'currencyCode',
];
const FINANCIAL_FIELDS = ['developmentPrice', 'currencyCode'];

const SORT_FIELDS = {
  code: 'code',
  name: 'name',
  createdAt: 'createdAt',
  startDate: 'startDate',
  estimatedDeliveryDate: 'estimatedDeliveryDate',
};

const includes = [
  { model: Client, as: 'client', attributes: ['id', 'name', 'status', 'archivedAt'] },
  { model: Opportunity, as: 'opportunity', attributes: ['id', 'title', 'stage'] },
  { model: Employee, as: 'manager', attributes: ['id', 'fullName', 'position', 'status'] },
];

const invalid = (field, message) => AppError.validation([{ field, location: 'body', message }]);

function serialize(project, { canSeeFinancial }) {
  const data = {
    id: project.id,
    code: project.code,
    name: project.name,
    description: project.description,
    category: project.category,
    status: project.status,
    priority: project.priority,
    client: project.client
      ? { id: project.client.id, name: project.client.name, status: project.client.status, isArchived: Boolean(project.client.archivedAt) }
      : null,
    opportunity: project.opportunity
      ? { id: project.opportunity.id, title: project.opportunity.title, stage: project.opportunity.stage }
      : null,
    manager: project.manager
      ? { id: project.manager.id, fullName: project.manager.fullName, position: project.manager.position, status: project.manager.status }
      : null,
    startDate: project.startDate,
    estimatedDeliveryDate: project.estimatedDeliveryDate,
    actualDeliveryDate: project.actualDeliveryDate,
    technologies: project.technologies ?? [],
    repositoryUrl: project.repositoryUrl,
    productionUrl: project.productionUrl,
    isArchived: Boolean(project.archivedAt),
    archivedAt: project.archivedAt,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };
  if (canSeeFinancial) {
    data.developmentPrice = project.developmentPrice;
    data.currencyCode = project.currencyCode;
  }
  return data;
}

const snapshot = (project) => Object.fromEntries(FIELDS.map((field) => [field, project[field] ?? null]));

/** Cambios realmente distintos (precio como decimal, tecnologías como lista). */
function realChanges(before, requested) {
  return Object.fromEntries(
    Object.entries(requested).filter(([field, value]) => {
      if (field === 'developmentPrice' && value !== null && before[field] !== null) {
        return !sameDecimal(value, before[field], 2);
      }
      if (field === 'technologies') return JSON.stringify(value ?? []) !== JSON.stringify(before[field] ?? []);
      return value !== before[field];
    })
  );
}

function assertDates(merged) {
  if (merged.startDate && merged.estimatedDeliveryDate && merged.estimatedDeliveryDate < merged.startDate) {
    throw invalid('estimatedDeliveryDate', 'La entrega estimada no puede ser anterior al inicio');
  }
  if (merged.startDate && merged.actualDeliveryDate && merged.actualDeliveryDate < merged.startDate) {
    throw invalid('actualDeliveryDate', 'La entrega real no puede ser anterior al inicio');
  }
}

/**
 * Verifica cliente, oportunidad y responsable. Devuelve el clientId final
 * (si solo llega la oportunidad, el cliente es el de la oportunidad).
 */
async function assertRelations(companyId, merged, changed, transaction) {
  let { clientId } = merged;

  if (merged.opportunityId && (changed.has('opportunityId') || changed.has('clientId'))) {
    const opportunity = await Opportunity.findOne({ where: tenantWhere(companyId, { id: merged.opportunityId }), transaction });
    if (!opportunity) throw invalid('opportunityId', 'La oportunidad no existe en la empresa');
    if (opportunity.stage !== 'won') throw invalid('opportunityId', 'Solo se puede vincular una oportunidad ganada');
    if (!clientId) clientId = opportunity.clientId;
    if (opportunity.clientId !== clientId) throw invalid('opportunityId', 'La oportunidad no pertenece a ese cliente');
  }

  if (clientId && (changed.has('clientId') || changed.has('opportunityId'))) {
    const client = await Client.findOne({ where: tenantWhere(companyId, { id: clientId }), transaction });
    if (!client) throw invalid('clientId', 'El cliente no existe en la empresa');
    if (client.archivedAt) throw invalid('clientId', 'El cliente está archivado');
  }

  if (merged.managerEmployeeId && changed.has('managerEmployeeId')) {
    const manager = await Employee.findOne({ where: tenantWhere(companyId, { id: merged.managerEmployeeId }), transaction });
    if (!manager) throw invalid('managerEmployeeId', 'El responsable no existe en el equipo');
    if (manager.status !== 'active') throw invalid('managerEmployeeId', 'El responsable debe ser un colaborador activo');
  }

  return clientId ?? null;
}

async function lockEditable(companyId, id, transaction, access) {
  const project = await findVisibleProject(companyId, id, access, { lock: transaction.LOCK.UPDATE, transaction });
  if (project.archivedAt) throw AppError.conflict('El proyecto está archivado: desarchívalo antes de modificarlo');
  return project;
}

async function reload(project, transaction, actor) {
  await project.reload({ include: includes, transaction });
  return serialize(project, actor);
}

async function recordStatus(companyId, project, fromStatus, note, actor, transaction) {
  await ProjectStatusHistory.create(
    {
      companyId,
      projectId: project.id,
      fromStatus,
      toStatus: project.status,
      note: note ?? null,
      changedByUserId: actor.userId ?? null,
      changedAt: new Date(),
    },
    { transaction }
  );
}

/* ------------------------------------------------------------------ */

async function list(companyId, filters, access) {
  const { canSeeFinancial } = access;
  const { page, limit, offset } = getPagination(filters);
  const where = applyScope(tenantWhere(companyId), companyId, await resolveScope(companyId, access));

  const archived = filters.archived ?? 'false';
  if (archived === 'false') where.archivedAt = null;
  if (archived === 'true') where.archivedAt = { [Op.ne]: null };

  if (filters.status) where.status = filters.status;
  else if (filters.group === 'active') where.status = ACTIVE_STATUSES;
  else if (filters.group === 'closed') where.status = CLOSED_STATUSES;
  if (filters.clientId) where.clientId = filters.clientId;
  if (filters.managerId) where.managerEmployeeId = filters.managerId;
  if (filters.priority) where.priority = filters.priority;
  if (filters.category) where.category = filters.category;
  if (filters.search) {
    const term = `%${filters.search}%`;
    where[Op.or] = [{ name: { [Op.like]: term } }, { code: { [Op.like]: term } }, { description: { [Op.like]: term } }];
  }

  const sortField = SORT_FIELDS[filters.sort] ?? 'code';
  const order = filters.order === 'asc' ? 'ASC' : filters.order === 'desc' ? 'DESC' : sortField === 'code' ? 'DESC' : 'ASC';

  const { rows, count } = await Project.findAndCountAll({
    where,
    include: includes,
    order: [[sortField, order], ['code', 'DESC']],
    limit,
    offset,
    distinct: true,
  });
  return { rows: rows.map((p) => serialize(p, { canSeeFinancial })), meta: buildPaginationMeta({ total: count, page, limit }) };
}

/** Cantidad de proyectos (no archivados) por estado, dentro de lo que el actor puede ver. */
async function summary(companyId, access) {
  const where = applyScope(tenantWhere(companyId, { archivedAt: null }), companyId, await resolveScope(companyId, access));
  const rows = await Project.findAll({
    where,
    attributes: ['status', [sequelize.fn('COUNT', sequelize.col('id')), 'count']],
    group: ['status'],
    raw: true,
  });
  const byStatus = Object.fromEntries(PROJECT_STATUSES.map((status) => [status, 0]));
  for (const row of rows) byStatus[row.status] = Number(row.count);
  return {
    byStatus,
    total: Object.values(byStatus).reduce((sum, n) => sum + n, 0),
    active: ACTIVE_STATUSES.reduce((sum, status) => sum + byStatus[status], 0),
  };
}

/** Detalle: además, la próxima entrega pendiente y la versión vigente en producción. */
async function getById(companyId, id, access) {
  const project = await findVisibleProject(companyId, id, access, { include: includes });
  const [nextMilestone, currentVersion] = await Promise.all([
    ProjectMilestone.findOne({
      where: tenantWhere(companyId, { projectId: project.id, status: 'pending' }),
      attributes: ['id', 'title', 'dueDate'],
      order: [['dueDate', 'ASC']],
    }),
    ProjectVersion.findOne({
      where: tenantWhere(companyId, { projectId: project.id, environment: 'production' }),
      attributes: ['id', 'version', 'releasedAt'],
      order: [['releasedAt', 'DESC'], ['createdAt', 'DESC']],
    }),
  ]);
  return {
    ...serialize(project, access),
    nextMilestone: nextMilestone ? { id: nextMilestone.id, title: nextMilestone.title, dueDate: nextMilestone.dueDate } : null,
    currentVersion: currentVersion ? { id: currentVersion.id, version: currentVersion.version, releasedAt: currentVersion.releasedAt } : null,
  };
}

async function create(companyId, data, actor) {
  if (!actor.canSeeFinancial && FINANCIAL_FIELDS.some((field) => data[field] != null)) {
    throw AppError.forbidden('Registrar el precio del proyecto requiere el permiso de ver la información financiera de proyectos');
  }

  try {
    return await sequelize.transaction(async (transaction) => {
      const { baseCurrency, timezone } = await currencyService.getBaseCurrency(companyId, transaction);
      const status = data.status ?? 'idea';

      const values = {
        name: data.name,
        description: data.description ?? null,
        category: data.category,
        clientId: data.clientId ?? null,
        opportunityId: data.opportunityId ?? null,
        status,
        priority: data.priority ?? 'medium',
        managerEmployeeId: data.managerEmployeeId ?? null,
        startDate: data.startDate ?? null,
        estimatedDeliveryDate: data.estimatedDeliveryDate ?? null,
        actualDeliveryDate: data.actualDeliveryDate ?? null,
        technologies: data.technologies ?? [],
        repositoryUrl: data.repositoryUrl ?? null,
        productionUrl: data.productionUrl ?? null,
        developmentPrice: data.developmentPrice ?? null,
        currencyCode: data.currencyCode ?? baseCurrency,
      };
      if (status === 'production' && !values.actualDeliveryDate) values.actualDeliveryDate = todayIn(timezone);

      assertDates(values);
      values.clientId = await assertRelations(companyId, values, new Set(Object.keys(values)), transaction);
      if (data.currencyCode) await currencyService.assertActiveCurrency(companyId, values.currencyCode, transaction);

      const settings = await CompanySetting.findOne({ where: { companyId }, transaction });
      const code = await sequenceService.nextCode(companyId, PROJECT_SEQUENCE, settings?.projectCodePrefix ?? 'PRJ-', transaction);

      const project = await Project.create({ companyId, code, ...values }, { transaction });
      await recordStatus(companyId, project, null, null, actor, transaction);
      await audit.record(
        { ...actor, action: 'project.created', entityType: 'project', entityId: project.id, newValues: snapshot(project) },
        transaction
      );
      return reload(project, transaction, actor);
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) {
      throw AppError.conflict('El código del proyecto ya existe: revisa el prefijo en Preferencias e inténtalo de nuevo');
    }
    throw error;
  }
}

async function update(companyId, id, data, actor) {
  if (!actor.canSeeFinancial && FINANCIAL_FIELDS.some((field) => data[field] !== undefined)) {
    throw AppError.forbidden('Modificar el precio del proyecto requiere el permiso de ver la información financiera de proyectos');
  }

  return sequelize.transaction(async (transaction) => {
    const project = await lockEditable(companyId, id, transaction, actor);
    const before = snapshot(project);

    const requested = Object.fromEntries(
      EDITABLE.filter((field) => data[field] !== undefined).map((field) => [field, data[field] ?? null])
    );
    if ('technologies' in requested && requested.technologies === null) requested.technologies = [];
    const changes = realChanges(before, requested);

    // Si cambia el cliente y no se indica oportunidad, la de otro cliente se desvincula.
    if ('clientId' in changes && !('opportunityId' in changes) && before.opportunityId) {
      const opportunity = await Opportunity.findByPk(before.opportunityId, { transaction });
      if (opportunity && opportunity.clientId !== changes.clientId) changes.opportunityId = null;
    }

    const merged = { ...before, ...changes };
    assertDates(merged);
    const finalClientId = await assertRelations(companyId, merged, new Set(Object.keys(changes)), transaction);
    if (finalClientId !== merged.clientId) changes.clientId = finalClientId;
    if ('currencyCode' in changes) await currencyService.assertActiveCurrency(companyId, changes.currencyCode, transaction);

    const diff = audit.diffValues(before, { ...before, ...changes }, Object.keys(changes));
    if (diff) {
      await project.update(changes, { transaction });
      await audit.record({ ...actor, action: 'project.updated', entityType: 'project', entityId: project.id, ...diff }, transaction);
    }
    return reload(project, transaction, actor);
  });
}

/** data: { status, note? } */
async function changeStatus(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const project = await lockEditable(companyId, id, transaction, actor);
    const fromStatus = project.status;
    const { status, note } = data;

    if (status === fromStatus) throw AppError.conflict('El proyecto ya está en ese estado');
    if (CLOSED_STATUSES.includes(fromStatus) && !note) {
      throw invalid('note', 'Para reabrir un proyecto finalizado o cancelado, explica el motivo en la nota');
    }

    const changes = { status };
    if (status === 'production' && !project.actualDeliveryDate) {
      const { timezone } = await currencyService.getBaseCurrency(companyId, transaction);
      changes.actualDeliveryDate = todayIn(timezone);
      assertDates({ ...snapshot(project), ...changes });
    }

    const before = snapshot(project);
    await project.update(changes, { transaction });
    await recordStatus(companyId, project, fromStatus, note, actor, transaction);
    await audit.record(
      {
        ...actor,
        action: 'project.status_changed',
        entityType: 'project',
        entityId: project.id,
        ...audit.diffValues(before, { ...before, ...changes }, Object.keys(changes)),
      },
      transaction
    );
    return reload(project, transaction, actor);
  });
}

async function statusHistory(companyId, id, access) {
  const project = await findVisibleProject(companyId, id, access);
  const rows = await ProjectStatusHistory.findAll({
    where: tenantWhere(companyId, { projectId: project.id }),
    include: [{ model: User, as: 'changedBy', attributes: ['id', 'fullName'], paranoid: false }],
    order: [['changedAt', 'DESC']],
  });
  return rows.map((row) => ({
    id: row.id,
    fromStatus: row.fromStatus,
    toStatus: row.toStatus,
    note: row.note,
    changedAt: row.changedAt,
    changedBy: row.changedBy ? { id: row.changedBy.id, fullName: row.changedBy.fullName } : null,
  }));
}

async function setArchived(companyId, id, archived, actor) {
  return sequelize.transaction(async (transaction) => {
    const project = await findVisibleProject(companyId, id, actor, { lock: transaction.LOCK.UPDATE, transaction });
    if (Boolean(project.archivedAt) === archived) {
      throw AppError.conflict(archived ? 'El proyecto ya está archivado' : 'El proyecto no está archivado');
    }
    if (archived && ACTIVE_STATUSES.includes(project.status)) {
      throw AppError.conflict('El proyecto está en curso: finalízalo, suspéndelo o cancélalo antes de archivarlo');
    }

    await project.update({ archivedAt: archived ? new Date() : null }, { transaction });
    await audit.record(
      {
        ...actor,
        action: archived ? 'project.archived' : 'project.unarchived',
        entityType: 'project',
        entityId: project.id,
        oldValues: { archived: !archived },
        newValues: { archived },
      },
      transaction
    );
    return reload(project, transaction, actor);
  });
}

module.exports = { list, summary, getById, create, update, changeStatus, statusHistory, setArchived, lockEditable };
