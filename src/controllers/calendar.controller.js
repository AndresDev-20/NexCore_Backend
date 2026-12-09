'use strict';

/** Calendario (Fase 21, tarea 21.3). */
const calendarService = require('../services/calendar.service');
const eventService = require('../services/calendar-event.service');
const { hasPermission } = require('../middlewares/authorize');
const { actorFromRequest } = require('../services/audit.service');
const { accessFromRequest } = require('../services/project-access.service');
const { sendSuccess, sendCreated } = require('../utils/response');

const MODULES = { tasks: 'tasks.read', projects: 'projects.read', finance: 'finance.read', contracts: 'contracts.read', infrastructure: 'infrastructure.read', clients: 'clients.read', coffee: 'coffee.read' };

/** Actor: auditoría, alcance de proyectos, superadministrador y qué módulos ve. */
async function actor(req) {
  const keys = Object.keys(MODULES);
  const values = await Promise.all(keys.map((k) => hasPermission(req, MODULES[k])));
  return {
    ...actorFromRequest(req),
    ...accessFromRequest(req),
    isSuperadmin: Boolean(req.auth.access?.isSuperadmin),
    can: Object.fromEntries(keys.map((k, i) => [k, values[i]])),
  };
}

async function feed(req, res) {
  return sendSuccess(res, await calendarService.feed(req.auth.companyId, req.validated, await actor(req)));
}

async function showEvent(req, res) {
  return sendSuccess(res, await eventService.getById(req.auth.companyId, req.validated.id, await actor(req)));
}

async function createEvent(req, res) {
  const { event } = await eventService.create(req.auth.companyId, req.validated, await actor(req));
  return sendCreated(res, event);
}

async function updateEvent(req, res) {
  const { id, ...data } = req.validated;
  const { event } = await eventService.update(req.auth.companyId, id, data, await actor(req));
  return sendSuccess(res, event);
}

async function cancelEvent(req, res) {
  return sendSuccess(res, await eventService.cancel(req.auth.companyId, req.validated.id, await actor(req)));
}

module.exports = { feed, showEvent, createEvent, updateEvent, cancelEvent };
