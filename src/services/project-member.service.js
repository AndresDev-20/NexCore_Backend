'use strict';

/**
 * Equipo de cada proyecto (Fase 11, tarea 11.2).
 *
 * Reglas:
 * - Solo se agregan colaboradores activos de la empresa, y una sola vez
 *   mientras estén activos en el proyecto (también lo garantiza la base).
 * - Retirar a un miembro guarda su fecha de salida (por defecto, hoy); la
 *   fila se conserva como historial y puede volver a entrar más adelante.
 * - Las fechas de entrada y salida no pueden ser futuras, y la salida no puede
 *   ser anterior a la entrada.
 * - Con el proyecto archivado no se modifica el equipo.
 * - Todo respeta la visibilidad del proyecto y queda en auditoría.
 */
const { UniqueConstraintError } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, Employee, ProjectMember } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { todayIn } = require('../utils/dates');
const currencyService = require('./currency.service');
const projectService = require('./project.service');
const { findVisibleProject } = require('./project-access.service');
const audit = require('./audit.service');

const employeeInclude = {
  model: Employee,
  as: 'employee',
  attributes: ['id', 'fullName', 'position', 'status', 'userId'],
};

const invalid = (field, message) => AppError.validation([{ field, location: 'body', message }]);

function serialize(member) {
  return {
    id: member.id,
    projectId: member.projectId,
    employee: member.employee
      ? {
          id: member.employee.id,
          fullName: member.employee.fullName,
          position: member.employee.position,
          status: member.employee.status,
          hasUser: Boolean(member.employee.userId),
        }
      : null,
    role: member.role,
    joinedAt: member.joinedAt,
    leftAt: member.leftAt,
    isActive: !member.leftAt,
    createdAt: member.createdAt,
  };
}

const snapshot = (member) => ({
  projectId: member.projectId,
  employeeId: member.employeeId,
  role: member.role ?? null,
  joinedAt: member.joinedAt,
  leftAt: member.leftAt ?? null,
});

async function today(companyId, transaction) {
  const { timezone } = await currencyService.getBaseCurrency(companyId, transaction);
  return todayIn(timezone);
}

/** El miembro, su proyecto (visible y editable, bloqueado) y el miembro bloqueado. */
async function lockMember(companyId, id, actor, transaction) {
  const found = await findInCompany(ProjectMember, companyId, id, { transaction, notFoundMessage: 'Miembro no encontrado' });
  await projectService.lockEditable(companyId, found.projectId, transaction, actor);
  return ProjectMember.findByPk(found.id, { lock: transaction.LOCK.UPDATE, transaction });
}

/* ------------------------------------------------------------------ */

async function listByProject(companyId, projectId, { includeFormer = false } = {}, access) {
  const project = await findVisibleProject(companyId, projectId, access);
  const where = tenantWhere(companyId, { projectId: project.id });
  if (!includeFormer) where.leftAt = null;
  const members = await ProjectMember.findAll({
    where,
    include: [employeeInclude],
    order: [['leftAt', 'ASC'], [{ model: Employee, as: 'employee' }, 'fullName', 'ASC']],
  });
  // Activos primero (left_at NULL ordena antes en MySQL con ASC).
  return members.map(serialize);
}

async function add(companyId, projectId, data, actor) {
  try {
    return await sequelize.transaction(async (transaction) => {
      const project = await projectService.lockEditable(companyId, projectId, transaction, actor);

      const employee = await Employee.findOne({ where: tenantWhere(companyId, { id: data.employeeId }), transaction });
      if (!employee) throw invalid('employeeId', 'El colaborador no existe en el equipo');
      if (employee.status !== 'active') throw invalid('employeeId', 'Solo se agregan colaboradores activos');

      const currentDay = await today(companyId, transaction);
      const joinedAt = data.joinedAt ?? currentDay;
      if (joinedAt > currentDay) throw invalid('joinedAt', 'La fecha de entrada no puede ser futura');
      const member = await ProjectMember.create(
        { companyId, projectId: project.id, employeeId: employee.id, role: data.role ?? null, joinedAt },
        { transaction }
      );
      await audit.record(
        { ...actor, action: 'project_member.added', entityType: 'project_member', entityId: member.id, newValues: { ...snapshot(member), fullName: employee.fullName } },
        transaction
      );
      await member.reload({ include: [employeeInclude], transaction });
      return serialize(member);
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) {
      throw AppError.conflict('Ese colaborador ya es miembro activo del proyecto', [{ field: 'employeeId', message: 'Ya es miembro' }]);
    }
    throw error;
  }
}

async function update(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const member = await lockMember(companyId, id, actor, transaction);
    if (member.leftAt) throw AppError.conflict('El colaborador ya salió del proyecto: no se modifica');

    const before = snapshot(member);
    const changes = {};
    if (data.role !== undefined && (data.role ?? null) !== before.role) changes.role = data.role ?? null;
    if (data.joinedAt !== undefined && data.joinedAt !== before.joinedAt) {
      if (data.joinedAt > (await today(companyId, transaction))) throw invalid('joinedAt', 'La fecha de entrada no puede ser futura');
      changes.joinedAt = data.joinedAt;
    }

    const diff = audit.diffValues(before, { ...before, ...changes }, Object.keys(changes));
    if (diff) {
      await member.update(changes, { transaction });
      await audit.record({ ...actor, action: 'project_member.updated', entityType: 'project_member', entityId: member.id, ...diff }, transaction);
    }
    await member.reload({ include: [employeeInclude], transaction });
    return serialize(member);
  });
}

/** Retirar del proyecto: guarda la fecha de salida (por defecto hoy). */
async function remove(companyId, id, { leftAt } = {}, actor) {
  return sequelize.transaction(async (transaction) => {
    const member = await lockMember(companyId, id, actor, transaction);
    if (member.leftAt) throw AppError.conflict('El colaborador ya salió del proyecto');

    const currentDay = await today(companyId, transaction);
    const date = leftAt ?? currentDay;
    if (date > currentDay) throw invalid('leftAt', 'La fecha de salida no puede ser futura');
    if (date < member.joinedAt) throw invalid('leftAt', 'La fecha de salida no puede ser anterior a la de entrada');

    await member.update({ leftAt: date }, { transaction });
    await audit.record(
      { ...actor, action: 'project_member.removed', entityType: 'project_member', entityId: member.id, oldValues: { leftAt: null }, newValues: { leftAt: date } },
      transaction
    );
    await member.reload({ include: [employeeInclude], transaction });
    return serialize(member);
  });
}

module.exports = { listByProject, add, update, remove };
