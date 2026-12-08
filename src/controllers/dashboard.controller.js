'use strict';

/** Dashboard (Fase 25). */
const dashboardService = require('../services/dashboard.service');
const trendsService = require('../services/dashboard-trends.service');
const { today } = require('../services/finance-document.helpers');
const { accessFromRequest } = require('../services/project-access.service');
const { sendSuccess } = require('../utils/response');

/** Permisos ya cargados por authorize() y el alcance de proyectos del usuario. */
const access = (req) => ({ ...req.auth.access, ...accessFromRequest(req) });

/** GET /dashboard */
async function overview(req, res) {
  return sendSuccess(res, await dashboardService.overview(req.auth.companyId, access(req)));
}

/** GET /dashboard/trends?months=12 */
async function trends(req, res) {
  const permissions = req.auth.access;
  const canSee = (key) => Boolean(permissions.isSuperadmin || permissions.permissionSet.has(key));
  const day = await today(req.auth.companyId);
  return sendSuccess(res, await trendsService.trends(req.auth.companyId, day, { months: req.validated.months, canSee }));
}

module.exports = { overview, trends };
