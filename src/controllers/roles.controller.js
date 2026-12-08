'use strict';

const rolesService = require('../services/roles.service');
const { actorFromRequest } = require('../services/audit.service');
const { sendSuccess, sendCreated, sendNoContent } = require('../utils/response');

/** Actor con lo que necesitan las reglas anti-escalamiento. */
function actor(req) {
  return {
    ...actorFromRequest(req),
    isSuperadmin: Boolean(req.auth.access?.isSuperadmin),
    permissions: req.auth.access?.permissions ?? [],
  };
}

/** GET /roles */
async function list(req, res) {
  return sendSuccess(res, await rolesService.listRoles(req.auth.companyId));
}

/** GET /roles/:id */
async function show(req, res) {
  return sendSuccess(res, await rolesService.getRole(req.auth.companyId, req.validated.id));
}

/** POST /roles */
async function create(req, res) {
  return sendCreated(res, await rolesService.createRole(req.auth.companyId, req.validated, actor(req)));
}

/** PATCH /roles/:id */
async function update(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await rolesService.updateRole(req.auth.companyId, id, data, actor(req)));
}

/** DELETE /roles/:id */
async function remove(req, res) {
  await rolesService.deleteRole(req.auth.companyId, req.validated.id, actor(req));
  return sendNoContent(res);
}

/** GET /permissions */
async function permissions(req, res) {
  return sendSuccess(res, await rolesService.listPermissions());
}

module.exports = { list, show, create, update, remove, permissions };
