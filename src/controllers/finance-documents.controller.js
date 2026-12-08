'use strict';

/** Controlador común de cuentas por cobrar y por pagar (Fase 13). */
const AppError = require('../utils/AppError');
const { hasPermission } = require('../middlewares/authorize');
const { actorFromRequest } = require('../services/audit.service');
const { sendSuccess, sendCreated, sendNoContent, sendPaginated } = require('../utils/response');

/** @param {object} service servicio creado con createDocumentService */
function documentController(service) {
  return {
    async list(req, res) {
      const { rows, meta } = await service.list(req.auth.companyId, req.validated);
      return sendPaginated(res, rows, meta);
    },
    async show(req, res) {
      return sendSuccess(res, await service.getById(req.auth.companyId, req.validated.id));
    },
    /** Con `issue: true` crea y emite en un paso: exige también finance.approve. */
    async create(req, res) {
      const { issue, ...data } = req.validated;
      if (issue && !(await hasPermission(req, 'finance.approve'))) {
        throw AppError.forbidden('Puedes guardar el borrador, pero emitir requiere el permiso finance.approve');
      }
      return sendCreated(res, await service.create(req.auth.companyId, data, actorFromRequest(req), { issue: Boolean(issue) }));
    },
    async update(req, res) {
      const { id, ...data } = req.validated;
      return sendSuccess(res, await service.update(req.auth.companyId, id, data, actorFromRequest(req)));
    },
    async remove(req, res) {
      await service.removeDraft(req.auth.companyId, req.validated.id, actorFromRequest(req));
      return sendNoContent(res);
    },
    async issue(req, res) {
      const { id, ...data } = req.validated;
      return sendSuccess(res, await service.issue(req.auth.companyId, id, data, actorFromRequest(req)));
    },
    async voidOne(req, res) {
      const { id, ...data } = req.validated;
      return sendSuccess(res, await service.voidDocument(req.auth.companyId, id, data, actorFromRequest(req)));
    },
  };
}

module.exports = { documentController };
