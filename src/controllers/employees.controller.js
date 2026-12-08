'use strict';

const employeeService = require('../services/employee.service');
const { actorFromRequest } = require('../services/audit.service');
const { sendSuccess, sendCreated, sendPaginated } = require('../utils/response');

/** ¿Puede ver y modificar el costo por hora? (permiso team.costs) */
function canSeeCosts(req) {
  const access = req.auth.access;
  return Boolean(access?.isSuperadmin || access?.permissionSet.has('team.costs'));
}

function actor(req) {
  return { ...actorFromRequest(req), canSeeCosts: canSeeCosts(req) };
}

/** GET /employees */
async function list(req, res) {
  const { rows, meta } = await employeeService.list(req.auth.companyId, req.validated, {
    canSeeCosts: canSeeCosts(req),
  });
  return sendPaginated(res, rows, meta);
}

/** GET /employees/:id */
async function show(req, res) {
  const employee = await employeeService.getById(req.auth.companyId, req.validated.id, {
    canSeeCosts: canSeeCosts(req),
  });
  return sendSuccess(res, employee);
}

/** POST /employees */
async function create(req, res) {
  return sendCreated(res, await employeeService.create(req.auth.companyId, req.validated, actor(req)));
}

/** PATCH /employees/:id */
async function update(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await employeeService.update(req.auth.companyId, id, data, actor(req)));
}

module.exports = { list, show, create, update };
