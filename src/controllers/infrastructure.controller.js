'use strict';

/** Dominios, servicios y renovaciones próximas (Fase 15, tarea 15.2). */
const domainService = require('../services/domain.service');
const infraService = require('../services/infrastructure-service.service');
const renewalsService = require('../services/infrastructure-renewals.service');
const costsService = require('../services/infrastructure-costs.service');
const { access, actor } = require('./servers.controller');
const { sendSuccess, sendCreated, sendPaginated } = require('../utils/response');

/** list / show / create / update sobre un servicio con la misma forma. */
function crud(service) {
  return {
    async list(req, res) {
      const { rows, meta } = await service.list(req.auth.companyId, req.validated, access(req));
      return sendPaginated(res, rows, meta);
    },
    async show(req, res) {
      return sendSuccess(res, await service.getById(req.auth.companyId, req.validated.id, access(req)));
    },
    async create(req, res) {
      return sendCreated(res, await service.create(req.auth.companyId, req.validated, actor(req)));
    },
    async update(req, res) {
      const { id, ...data } = req.validated;
      return sendSuccess(res, await service.update(req.auth.companyId, id, data, actor(req)));
    },
  };
}

async function renewals(req, res) {
  return sendSuccess(res, await renewalsService.upcoming(req.auth.companyId, req.validated, access(req)));
}

/** Costos de infraestructura: real (cuentas por pagar de servidores) frente a contratado. */
async function costs(req, res) {
  return sendSuccess(res, await costsService.summary(req.auth.companyId, req.validated));
}

module.exports = { domains: crud(domainService), services: crud(infraService), renewals, costs };
