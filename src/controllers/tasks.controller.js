'use strict';

/** Tareas (Fase 19, tarea 19.1). La visibilidad sigue la del proyecto. */
const taskService = require('../services/task.service');
const commentService = require('../services/task-comment.service');
const { hasPermission } = require('../middlewares/authorize');
const { actorFromRequest } = require('../services/audit.service');
const { accessFromRequest } = require('../services/project-access.service');
const { sendSuccess, sendCreated, sendPaginated, sendNoContent } = require('../utils/response');

/** Actor con su alcance de proyectos (canSeeAll, userId). */
const actor = (req) => ({ ...actorFromRequest(req), ...accessFromRequest(req) });

async function list(req, res) {
  const { rows, meta } = await taskService.list(req.auth.companyId, req.validated, accessFromRequest(req));
  return sendPaginated(res, rows, meta);
}

async function show(req, res) {
  return sendSuccess(res, await taskService.getById(req.auth.companyId, req.validated.id, accessFromRequest(req)));
}

async function create(req, res) {
  return sendCreated(res, await taskService.create(req.auth.companyId, req.validated, actor(req)));
}

async function update(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await taskService.update(req.auth.companyId, id, data, actor(req)));
}

async function move(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await taskService.move(req.auth.companyId, id, data, actor(req)));
}

async function remove(req, res) {
  await taskService.remove(req.auth.companyId, req.validated.id, actor(req));
  return sendNoContent(res);
}

/* ----------------------------- Comentarios ----------------------------- */

async function listComments(req, res) {
  return sendSuccess(res, await commentService.list(req.auth.companyId, req.validated.id, actor(req)));
}

async function addComment(req, res) {
  const { id, body } = req.validated;
  return sendCreated(res, await commentService.create(req.auth.companyId, id, { body }, actor(req)));
}

async function editComment(req, res) {
  const { id, body } = req.validated;
  return sendSuccess(res, await commentService.update(req.auth.companyId, id, { body }, actor(req)));
}

async function removeComment(req, res) {
  await commentService.remove(req.auth.companyId, req.validated.id, { ...actor(req), canModerate: await hasPermission(req, 'tasks.delete') });
  return sendNoContent(res);
}

module.exports = { list, show, create, update, move, remove, listComments, addComment, editComment, removeComment, actor };
