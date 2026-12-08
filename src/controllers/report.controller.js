'use strict';

/** Reportes (Fase 27). */
const reportService = require('../services/report.service');
const exportService = require('../services/report-export.service');
const { actorFromRequest } = require('../services/audit.service');
const { FILTER_FIELDS } = require('../validators/report.validator');
const { sendSuccess } = require('../utils/response');

/** GET /reports */
async function list(req, res) {
  return sendSuccess(res, reportService.list(req.auth.access));
}

/** GET /reports/:key?dateFrom&dateTo&clientId&… */
async function run(req, res) {
  const filters = Object.fromEntries(FILTER_FIELDS.map((field) => [field, req.validated[field]]));
  const access = { ...req.auth.access, userId: req.auth.userId };
  return sendSuccess(res, await reportService.run(req.auth.companyId, req.validated.key, filters, access));
}

/** GET /reports/:key/export?format=xlsx|pdf&… — descarga el archivo (reports.export). */
async function exportOne(req, res) {
  const filters = Object.fromEntries(FILTER_FIELDS.map((field) => [field, req.validated[field]]));
  const access = { ...req.auth.access, userId: req.auth.userId };
  const file = await exportService.exportReport(req.auth.companyId, req.validated.key, req.validated.format, filters, access, actorFromRequest(req));
  res.set({
    'Content-Type': file.contentType,
    'Content-Disposition': `attachment; filename="${file.filename}"`,
    'Content-Length': file.buffer.length,
    'Cache-Control': 'no-store',
  });
  return res.send(file.buffer);
}

module.exports = { list, run, exportOne };
