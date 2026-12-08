'use strict';

const companyService = require('../services/company.service');
const { actorFromRequest } = require('../services/audit.service');
const { sendSuccess } = require('../utils/response');

/** GET /company */
async function show(req, res) {
  return sendSuccess(res, await companyService.getCompany(req.auth.companyId));
}

/** PATCH /company */
async function update(req, res) {
  const company = await companyService.updateCompany(
    req.auth.companyId,
    req.validated,
    actorFromRequest(req)
  );
  return sendSuccess(res, company);
}

/** GET /company/settings */
async function showSettings(req, res) {
  return sendSuccess(res, await companyService.getSettings(req.auth.companyId));
}

/** PATCH /company/settings */
async function updateSettings(req, res) {
  const settings = await companyService.updateSettings(
    req.auth.companyId,
    req.validated,
    actorFromRequest(req)
  );
  return sendSuccess(res, settings);
}

module.exports = { show, update, showSettings, updateSettings };
