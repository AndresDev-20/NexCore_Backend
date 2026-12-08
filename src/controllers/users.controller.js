'use strict';

const userService = require('../services/user.service');
const { actorFromRequest } = require('../services/audit.service');
const { sendSuccess, sendCreated, sendPaginated } = require('../utils/response');

/** Actor con lo que necesitan las reglas: si es superadministrador y sus permisos. */
function actor(req) {
  return {
    ...actorFromRequest(req),
    isSuperadmin: Boolean(req.auth.access?.isSuperadmin),
    permissions: req.auth.access?.permissions ?? [],
  };
}

/** GET /users */
async function list(req, res) {
  const { rows, meta } = await userService.list(req.auth.companyId, req.validated);
  return sendPaginated(res, rows, meta);
}

/** GET /users/:id */
async function show(req, res) {
  return sendSuccess(res, await userService.getById(req.auth.companyId, req.validated.id));
}

/**
 * POST /users
 * La respuesta incluye `temporaryPassword` UNA sola vez: no se puede volver a consultar.
 */
async function create(req, res) {
  const result = await userService.create(req.auth.companyId, req.validated, actor(req));
  res.set('Cache-Control', 'no-store');
  return sendCreated(res, result);
}

/** PATCH /users/:id */
async function update(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await userService.update(req.auth.companyId, id, data, actor(req)));
}

/** POST /users/:id/reset-password — también devuelve la contraseña temporal una sola vez. */
async function resetPassword(req, res) {
  const result = await userService.resetPassword(req.auth.companyId, req.validated.id, actor(req));
  res.set('Cache-Control', 'no-store');
  return sendSuccess(res, result);
}

module.exports = { list, show, create, update, resetPassword };
