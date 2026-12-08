'use strict';

/**
 * Dashboard (Fase 25): reúne indicadores de los módulos según los permisos de
 * quien consulta. Solo lee. Una sección sin permiso NO viene en la respuesta
 * (no llega vacía ni oculta): el frontend dibuja lo que recibe.
 *
 * access: { isSuperadmin, permissionSet, userId, canSeeAll }
 */
const { Op } = require('sequelize');
const { sequelize, Client, Employee, License, Task, Project } = require('../api/models');
const { tenantWhere } = require('../utils/tenant');
const { addDays } = require('../utils/dates');
const { today } = require('./finance-document.helpers');
const projectService = require('./project.service');
const { resolveScope, applyScope } = require('./project-access.service');
const { effectiveStatus } = require('./license.service');
const { CLOSED_TASK_STATUSES } = require('../constants/tasks');
const { financeIndicators, recurringIndicators } = require('./dashboard-finance.service');
const panelsService = require('./dashboard-panels.service');

/** Días que cuentan como «por vencer» en las tareas (hoy incluido). */
const DUE_SOON_DAYS = 7;
/** Estados en los que el proyecto ya está funcionando para el cliente. */
const LIVE_PROJECT_STATUSES = ['production', 'maintenance'];

const can = (access, key) => Boolean(access.isSuperadmin || access.permissionSet?.has(key));

/* --------------------------- indicadores operativos --------------------------- */

/** Proyectos visibles para el usuario (todos con projects.read_all; si no, en los que participa). */
async function projectIndicators(companyId, access) {
  const summary = await projectService.summary(companyId, access);
  return {
    total: summary.total,
    active: summary.active,
    live: LIVE_PROJECT_STATUSES.reduce((sum, status) => sum + summary.byStatus[status], 0),
    byStatus: summary.byStatus,
    scope: access.canSeeAll ? 'all' : 'own',
  };
}

/** Clientes y prospectos (sin archivados). */
async function clientIndicators(companyId) {
  const rows = await Client.findAll({
    where: tenantWhere(companyId, { archivedAt: null }),
    attributes: ['status', [sequelize.fn('COUNT', sequelize.col('id')), 'count']],
    group: ['status'],
    raw: true,
  });
  const count = (status) => Number(rows.find((r) => r.status === status)?.count ?? 0);
  return { active: count('client'), prospects: count('prospect'), inactive: count('inactive') };
}

/**
 * Mis tareas abiertas (asignadas a mi colaborador) en proyectos que puedo ver y
 * no archivados. Sin colaborador vinculado: linked false y ceros.
 */
async function myTaskIndicators(companyId, access, day) {
  const employee = await Employee.findOne({
    where: tenantWhere(companyId, { userId: access.userId, status: 'active' }),
    attributes: ['id'],
  });
  if (!employee) return { linked: false, open: 0, overdue: 0, dueSoon: 0, inReview: 0 };

  const scope = await resolveScope(companyId, access);
  const rows = await Task.findAll({
    where: tenantWhere(companyId, { assigneeEmployeeId: employee.id, status: { [Op.notIn]: CLOSED_TASK_STATUSES } }),
    include: [{ model: Project, as: 'project', attributes: [], where: applyScope({ archivedAt: null }, companyId, scope), required: true }],
    attributes: ['status', 'dueDate'],
    raw: true,
  });
  const soonLimit = addDays(day, DUE_SOON_DAYS - 1);
  return {
    linked: true,
    open: rows.length,
    overdue: rows.filter((t) => t.dueDate && t.dueDate < day).length,
    dueSoon: rows.filter((t) => t.dueDate && t.dueDate >= day && t.dueDate <= soonLimit).length,
    inReview: rows.filter((t) => t.status === 'in_review').length,
  };
}

/** Licencias no canceladas por el estado que ve el producto hoy (prueba o gracia vencidas = suspendida). */
async function licenseIndicators(companyId, day) {
  const rows = await License.findAll({
    where: tenantWhere(companyId, { status: { [Op.ne]: 'cancelled' } }),
    attributes: ['status', 'trialEndsOn', 'graceUntil'],
    raw: true,
  });
  const byStatus = { trial: 0, active: 0, past_due: 0, suspended: 0 };
  for (const row of rows) byStatus[effectiveStatus(row, day)] += 1;
  return { total: rows.length, byStatus };
}

/* --------------------------------- resumen --------------------------------- */

/** GET /dashboard: lo que el usuario puede ver, calculado en paralelo. */
async function overview(companyId, access) {
  const day = await today(companyId);
  const sections = {};
  const jobs = [];
  const add = (key, promise) => jobs.push(promise.then((value) => (sections[key] = value)));

  if (can(access, 'projects.read')) add('projects', projectIndicators(companyId, access));
  if (can(access, 'clients.read')) add('clients', clientIndicators(companyId));
  if (can(access, 'tasks.read')) add('myTasks', myTaskIndicators(companyId, access, day));
  if (can(access, 'licenses.read')) add('licenses', licenseIndicators(companyId, day));
  if (can(access, 'dashboard.financial')) {
    add('finance', financeIndicators(companyId, day, { withInfrastructure: can(access, 'infrastructure.financial') }));
  }
  // El MRR también lo ve quien ya lo ve en Contratos.
  if (can(access, 'dashboard.financial') || can(access, 'contracts.read')) add('recurring', recurringIndicators(companyId));

  // Paneles (25.4).
  const allowed = (key) => can(access, key);
  if (allowed('projects.read')) add('upcomingDeliveries', panelsService.upcomingDeliveries(companyId, access, day));
  if (allowed('dashboard.financial')) add('pendingPayments', panelsService.pendingPayments(companyId, day));
  if (['contracts.read', 'infrastructure.read', 'licenses.read'].some(allowed)) add('renewals', panelsService.renewals(companyId, day, allowed));
  add('recentActivity', panelsService.recentActivity(companyId, access.userId, allowed('audit.read')));
  if (allowed('products.read')) add('offlineInstallations', panelsService.offlineInstallations(companyId));
  await Promise.all(jobs);

  // Orden estable de las claves, sin importar cuál terminó primero.
  const operations = {};
  for (const key of ['projects', 'clients', 'myTasks', 'licenses']) if (key in sections) operations[key] = sections[key];
  const result = { today: day, operations };
  if (sections.finance) result.finance = sections.finance;
  if (sections.recurring) result.recurring = sections.recurring;
  const panels = {};
  for (const key of ['upcomingDeliveries', 'pendingPayments', 'renewals', 'recentActivity']) if (key in sections) panels[key] = sections[key];
  result.panels = panels;
  result.alerts = panelsService.alertsOf({ operations, finance: sections.finance, recurring: sections.recurring, panels, offline: sections.offlineInstallations });
  return result;
}

module.exports = { overview, DUE_SOON_DAYS, LIVE_PROJECT_STATUSES };
