'use strict';

/**
 * Versiones publicadas de los proyectos (Fase 11, tarea 11.3).
 *
 * Reglas:
 * - El número de versión no se repite dentro del proyecto (también lo
 *   garantiza la base) y sigue un formato tipo 1.2.0 (se acepta "v1.2.0" y
 *   sufijos como -beta.1).
 * - La fecha de publicación no puede ser futura (por defecto, hoy). Se guarda
 *   quién la registró.
 * - No se borran: son el historial de lo entregado. Se pueden corregir notas,
 *   fecha, ambiente o número. Con el proyecto archivado no se modifican.
 */
const { UniqueConstraintError } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, ProjectVersion, User } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { todayIn } = require('../utils/dates');
const currencyService = require('./currency.service');
const projectService = require('./project.service');
const { findVisibleProject } = require('./project-access.service');
const audit = require('./audit.service');

const EDITABLE = ['version', 'environment', 'releasedAt', 'notes'];

const releasedByInclude = { model: User, as: 'releasedBy', attributes: ['id', 'fullName'], paranoid: false };

const invalid = (field, message) => AppError.validation([{ field, location: 'body', message }]);

function serialize(version) {
  return {
    id: version.id,
    projectId: version.projectId,
    version: version.version,
    environment: version.environment,
    releasedAt: version.releasedAt,
    notes: version.notes,
    releasedBy: version.releasedBy ? { id: version.releasedBy.id, fullName: version.releasedBy.fullName } : null,
    createdAt: version.createdAt,
    updatedAt: version.updatedAt,
  };
}

const snapshot = (v) => ({
  projectId: v.projectId,
  version: v.version,
  environment: v.environment,
  releasedAt: v.releasedAt,
  notes: v.notes ?? null,
});

const duplicate = () =>
  AppError.conflict('Esa versión ya está registrada en el proyecto', [{ field: 'version', message: 'Versión repetida' }]);

async function today(companyId, transaction) {
  const { timezone } = await currencyService.getBaseCurrency(companyId, transaction);
  return todayIn(timezone);
}

/* ------------------------------------------------------------------ */

async function listByProject(companyId, projectId, access) {
  const project = await findVisibleProject(companyId, projectId, access);
  const rows = await ProjectVersion.findAll({
    where: tenantWhere(companyId, { projectId: project.id }),
    include: [releasedByInclude],
    order: [['releasedAt', 'DESC'], ['createdAt', 'DESC']],
  });
  return rows.map(serialize);
}

async function create(companyId, projectId, data, actor) {
  try {
    return await sequelize.transaction(async (transaction) => {
      const project = await projectService.lockEditable(companyId, projectId, transaction, actor);
      const currentDay = await today(companyId, transaction);
      const releasedAt = data.releasedAt ?? currentDay;
      if (releasedAt > currentDay) throw invalid('releasedAt', 'La fecha de publicación no puede ser futura');

      const version = await ProjectVersion.create(
        {
          companyId,
          projectId: project.id,
          version: data.version,
          environment: data.environment ?? 'production',
          releasedAt,
          notes: data.notes ?? null,
          releasedByUserId: actor.userId ?? null,
        },
        { transaction }
      );
      await audit.record(
        { ...actor, action: 'project_version.created', entityType: 'project_version', entityId: version.id, newValues: snapshot(version) },
        transaction
      );
      await version.reload({ include: [releasedByInclude], transaction });
      return serialize(version);
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw duplicate();
    throw error;
  }
}

async function update(companyId, id, data, actor) {
  try {
    return await sequelize.transaction(async (transaction) => {
      const found = await findInCompany(ProjectVersion, companyId, id, { transaction, notFoundMessage: 'Versión no encontrada' });
      await projectService.lockEditable(companyId, found.projectId, transaction, actor);
      const version = await ProjectVersion.findByPk(found.id, { lock: transaction.LOCK.UPDATE, transaction });

      const before = snapshot(version);
      const changes = Object.fromEntries(
        EDITABLE.filter((f) => data[f] !== undefined && (data[f] ?? null) !== before[f]).map((f) => [f, data[f] ?? null])
      );
      if (changes.releasedAt && changes.releasedAt > (await today(companyId, transaction))) {
        throw invalid('releasedAt', 'La fecha de publicación no puede ser futura');
      }

      const diff = audit.diffValues(before, { ...before, ...changes }, Object.keys(changes));
      if (diff) {
        await version.update(changes, { transaction });
        await audit.record({ ...actor, action: 'project_version.updated', entityType: 'project_version', entityId: version.id, ...diff }, transaction);
      }
      await version.reload({ include: [releasedByInclude], transaction });
      return serialize(version);
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw duplicate();
    throw error;
  }
}

module.exports = { listByProject, create, update };
