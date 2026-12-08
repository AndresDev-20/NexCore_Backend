'use strict';

const memberService = require('../services/project-member.service');
const { actorFromRequest } = require('../services/audit.service');
const { accessFromRequest } = require('../services/project-access.service');
const { sendSuccess, sendCreated } = require('../utils/response');

/** Visibilidad del proyecto (misma regla que /projects). */
const access = (req) => accessFromRequest(req);

const actor = (req) => ({ ...actorFromRequest(req), ...access(req) });

/** GET /projects/:id/members?includeFormer=true */
async function list(req, res) {
  const { id, includeFormer } = req.validated;
  return sendSuccess(res, await memberService.listByProject(req.auth.companyId, id, { includeFormer }, access(req)));
}

/** POST /projects/:id/members */
async function add(req, res) {
  const { id, ...data } = req.validated;
  return sendCreated(res, await memberService.add(req.auth.companyId, id, data, actor(req)));
}

/** PATCH /project-members/:id */
async function update(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await memberService.update(req.auth.companyId, id, data, actor(req)));
}

/** DELETE /project-members/:id?leftAt=AAAA-MM-DD — retira del proyecto (no borra) */
async function remove(req, res) {
  const { id, leftAt } = req.validated;
  return sendSuccess(res, await memberService.remove(req.auth.companyId, id, { leftAt }, actor(req)));
}

module.exports = { list, add, update, remove };
