'use strict';

/**
 * Visibilidad de proyectos (decisión Fase 11).
 *
 * - Quien tiene `projects.read_all` (por defecto Administrador, Finanzas,
 *   Project Manager y Comercial) o es superadministrador ve todos los de la
 *   empresa. Se asigna por rol desde la pantalla de Roles.
 * - Los demás (p. ej. Desarrollador) solo ven los proyectos de los que son
 *   responsables o miembros activos. El vínculo es usuario → colaborador
 *   (employees.user_id); sin colaborador activo vinculado no ven ninguno.
 * - Un proyecto que no se puede ver responde 404, igual que uno de otra
 *   empresa: no se revela que existe.
 */
const { Op, literal } = require('sequelize');
const { sequelize, Employee, Project } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');

/** Datos de acceso a partir de la petición: { canSeeAll, userId }. */
function accessFromRequest(req) {
  const auth = req.auth.access;
  return {
    canSeeAll: Boolean(auth?.isSuperadmin || auth?.permissionSet.has('projects.read_all')),
    userId: req.auth.userId,
  };
}

/**
 * Alcance del actor. access: { canSeeAll, userId }.
 * Devuelve null (ve todo) o { employeeId } (puede ser null: no ve nada).
 */
async function resolveScope(companyId, access, transaction) {
  if (access.canSeeAll) return null;
  const employee = await Employee.findOne({
    where: tenantWhere(companyId, { userId: access.userId, status: 'active' }),
    attributes: ['id'],
    transaction,
  });
  return { employeeId: employee?.id ?? null };
}

/** Condición de Sequelize para limitar `projects` al alcance (o null si ve todo). */
function visibleCondition(companyId, scope) {
  if (!scope) return null;
  if (!scope.employeeId) return { id: null }; // ningún proyecto
  const memberProjects = literal(
    `(SELECT pm.project_id FROM project_members pm WHERE pm.company_id = ${sequelize.escape(companyId)} ` +
      `AND pm.employee_id = ${sequelize.escape(scope.employeeId)} AND pm.left_at IS NULL)`
  );
  return { [Op.or]: [{ managerEmployeeId: scope.employeeId }, { id: { [Op.in]: memberProjects } }] };
}

/** Agrega la condición de visibilidad a un `where` (sin pisar otros Op.or). */
function applyScope(where, companyId, scope) {
  const condition = visibleCondition(companyId, scope);
  if (condition) where[Op.and] = [...(where[Op.and] ?? []), condition];
  return where;
}

/** findInCompany para proyectos, respetando la visibilidad (404 si no la tiene). */
async function findVisibleProject(companyId, id, access, options = {}) {
  const scope = await resolveScope(companyId, access, options.transaction);
  return findInCompany(Project, companyId, id, {
    ...options,
    where: applyScope({ ...(options.where ?? {}) }, companyId, scope),
    notFoundMessage: 'Proyecto no encontrado',
  });
}

module.exports = { accessFromRequest, resolveScope, applyScope, findVisibleProject };
