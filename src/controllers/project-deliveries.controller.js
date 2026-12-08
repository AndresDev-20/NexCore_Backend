'use strict';

/** Entregas (hitos) y versiones de proyectos. */
const milestoneService = require('../services/project-milestone.service');
const versionService = require('../services/project-version.service');
const { actorFromRequest } = require('../services/audit.service');
const { accessFromRequest } = require('../services/project-access.service');
const { sendSuccess, sendCreated } = require('../utils/response');

const actor = (req) => ({ ...actorFromRequest(req), ...accessFromRequest(req) });

/** GET /projects/:id/milestones */
async function listMilestones(req, res) {
  return sendSuccess(res, await milestoneService.listByProject(req.auth.companyId, req.validated.id, accessFromRequest(req)));
}

/** POST /projects/:id/milestones */
async function createMilestone(req, res) {
  const { id, ...data } = req.validated;
  return sendCreated(res, await milestoneService.create(req.auth.companyId, id, data, actor(req)));
}

/** PATCH /project-milestones/:id */
async function updateMilestone(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await milestoneService.update(req.auth.companyId, id, data, actor(req)));
}

/** POST /project-milestones/:id/status */
async function changeMilestoneStatus(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await milestoneService.changeStatus(req.auth.companyId, id, data, actor(req)));
}

/** GET /projects/:id/versions */
async function listVersions(req, res) {
  return sendSuccess(res, await versionService.listByProject(req.auth.companyId, req.validated.id, accessFromRequest(req)));
}

/** POST /projects/:id/versions */
async function createVersion(req, res) {
  const { id, ...data } = req.validated;
  return sendCreated(res, await versionService.create(req.auth.companyId, id, data, actor(req)));
}

/** PATCH /project-versions/:id */
async function updateVersion(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await versionService.update(req.auth.companyId, id, data, actor(req)));
}

module.exports = {
  listMilestones,
  createMilestone,
  updateMilestone,
  changeMilestoneStatus,
  listVersions,
  createVersion,
  updateVersion,
};
