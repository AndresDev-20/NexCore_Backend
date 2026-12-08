'use strict';

/**
 * Entregas (hitos) de los proyectos (Fase 11, tarea 11.3).
 *
 * Reglas:
 * - Toda entrega tiene fecha estimada. Está pendiente, entregada (con su
 *   fecha real, nunca futura) o cancelada. Una pendiente con la fecha
 *   estimada vencida se marca como atrasada (`isLate`, calculado).
 * - El estado cambia con su acción (POST /project-milestones/:id/status):
 *   entregar, cancelar o volver a pendiente (reabrir borra la fecha real).
 * - Solo se editan título, descripción y fecha estimada de las pendientes.
 * - No se borran (se cancelan). Con el proyecto archivado no se modifican.
 * - Todo respeta la visibilidad del proyecto y queda en auditoría.
 */
const AppError = require('../utils/AppError');
const { sequelize, ProjectMilestone } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { todayIn } = require('../utils/dates');
const currencyService = require('./currency.service');
const projectService = require('./project.service');
const { findVisibleProject } = require('./project-access.service');
const audit = require('./audit.service');

const EDITABLE = ['title', 'description', 'dueDate'];

const invalid = (field, message) => AppError.validation([{ field, location: 'body', message }]);

async function today(companyId, transaction) {
  const { timezone } = await currencyService.getBaseCurrency(companyId, transaction);
  return todayIn(timezone);
}

function serialize(milestone, currentDay) {
  return {
    id: milestone.id,
    projectId: milestone.projectId,
    title: milestone.title,
    description: milestone.description,
    dueDate: milestone.dueDate,
    status: milestone.status,
    deliveredAt: milestone.deliveredAt,
    isLate: milestone.status === 'pending' && milestone.dueDate < currentDay,
    // Entregada después de lo previsto (días de retraso), útil para reportes.
    daysLate:
      milestone.status === 'delivered' && milestone.deliveredAt > milestone.dueDate
        ? Math.round((Date.parse(milestone.deliveredAt) - Date.parse(milestone.dueDate)) / 86_400_000)
        : 0,
    createdAt: milestone.createdAt,
    updatedAt: milestone.updatedAt,
  };
}

const snapshot = (m) => ({
  projectId: m.projectId,
  title: m.title,
  description: m.description ?? null,
  dueDate: m.dueDate,
  status: m.status,
  deliveredAt: m.deliveredAt ?? null,
});

async function lockMilestone(companyId, id, actor, transaction) {
  const found = await findInCompany(ProjectMilestone, companyId, id, { transaction, notFoundMessage: 'Entrega no encontrada' });
  await projectService.lockEditable(companyId, found.projectId, transaction, actor);
  return ProjectMilestone.findByPk(found.id, { lock: transaction.LOCK.UPDATE, transaction });
}

/* ------------------------------------------------------------------ */

async function listByProject(companyId, projectId, access) {
  const project = await findVisibleProject(companyId, projectId, access);
  const rows = await ProjectMilestone.findAll({
    where: tenantWhere(companyId, { projectId: project.id }),
    order: [['dueDate', 'ASC'], ['createdAt', 'ASC']],
  });
  const currentDay = await today(companyId);
  return rows.map((m) => serialize(m, currentDay));
}

async function create(companyId, projectId, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const project = await projectService.lockEditable(companyId, projectId, transaction, actor);
    const milestone = await ProjectMilestone.create(
      { companyId, projectId: project.id, title: data.title, description: data.description ?? null, dueDate: data.dueDate },
      { transaction }
    );
    await audit.record(
      { ...actor, action: 'project_milestone.created', entityType: 'project_milestone', entityId: milestone.id, newValues: snapshot(milestone) },
      transaction
    );
    return serialize(milestone, await today(companyId, transaction));
  });
}

async function update(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const milestone = await lockMilestone(companyId, id, actor, transaction);
    if (milestone.status !== 'pending') {
      throw AppError.conflict('Solo se editan las entregas pendientes: vuelve a ponerla pendiente para modificarla');
    }
    const before = snapshot(milestone);
    const changes = Object.fromEntries(
      EDITABLE.filter((f) => data[f] !== undefined && (data[f] ?? null) !== before[f]).map((f) => [f, data[f] ?? null])
    );
    const diff = audit.diffValues(before, { ...before, ...changes }, Object.keys(changes));
    if (diff) {
      await milestone.update(changes, { transaction });
      await audit.record({ ...actor, action: 'project_milestone.updated', entityType: 'project_milestone', entityId: milestone.id, ...diff }, transaction);
    }
    return serialize(milestone, await today(companyId, transaction));
  });
}

/** data: { status: 'pending' | 'delivered' | 'cancelled', deliveredAt? } */
async function changeStatus(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const milestone = await lockMilestone(companyId, id, actor, transaction);
    const { status } = data;
    if (status === milestone.status) throw AppError.conflict('La entrega ya está en ese estado');

    const currentDay = await today(companyId, transaction);
    const changes = { status, deliveredAt: null };
    if (status === 'delivered') {
      changes.deliveredAt = data.deliveredAt ?? currentDay;
      if (changes.deliveredAt > currentDay) throw invalid('deliveredAt', 'La fecha de entrega no puede ser futura');
    } else if (data.deliveredAt !== undefined) {
      throw invalid('deliveredAt', 'La fecha de entrega solo aplica al entregar');
    }

    const before = snapshot(milestone);
    await milestone.update(changes, { transaction });
    const action = status === 'delivered' ? 'delivered' : status === 'cancelled' ? 'cancelled' : 'reopened';
    await audit.record(
      {
        ...actor,
        action: `project_milestone.${action}`,
        entityType: 'project_milestone',
        entityId: milestone.id,
        ...audit.diffValues(before, { ...before, ...changes }, ['status', 'deliveredAt']),
      },
      transaction
    );
    return serialize(milestone, currentDay);
  });
}

module.exports = { listByProject, create, update, changeStatus };
