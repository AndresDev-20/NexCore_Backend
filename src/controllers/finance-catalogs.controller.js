'use strict';

/** Proveedores y cuentas financieras (Fase 13, tarea 13.1). */
const vendorService = require('../services/vendor.service');
const accountService = require('../services/financial-account.service');
const { actorFromRequest } = require('../services/audit.service');
const { sendSuccess, sendCreated, sendPaginated } = require('../utils/response');

/* Proveedores */

async function listVendors(req, res) {
  const { rows, meta } = await vendorService.list(req.auth.companyId, req.validated);
  return sendPaginated(res, rows, meta);
}

async function showVendor(req, res) {
  return sendSuccess(res, await vendorService.getById(req.auth.companyId, req.validated.id));
}

async function createVendor(req, res) {
  return sendCreated(res, await vendorService.create(req.auth.companyId, req.validated, actorFromRequest(req)));
}

async function updateVendor(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await vendorService.update(req.auth.companyId, id, data, actorFromRequest(req)));
}

async function archiveVendor(req, res) {
  return sendSuccess(res, await vendorService.setArchived(req.auth.companyId, req.validated.id, true, actorFromRequest(req)));
}

async function unarchiveVendor(req, res) {
  return sendSuccess(res, await vendorService.setArchived(req.auth.companyId, req.validated.id, false, actorFromRequest(req)));
}

/* Cuentas financieras */

async function listAccounts(req, res) {
  return sendSuccess(res, await accountService.list(req.auth.companyId, req.validated));
}

async function showAccount(req, res) {
  return sendSuccess(res, await accountService.getById(req.auth.companyId, req.validated.id));
}

async function createAccount(req, res) {
  return sendCreated(res, await accountService.create(req.auth.companyId, req.validated, actorFromRequest(req)));
}

async function updateAccount(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await accountService.update(req.auth.companyId, id, data, actorFromRequest(req)));
}

module.exports = {
  listVendors,
  showVendor,
  createVendor,
  updateVendor,
  archiveVendor,
  unarchiveVendor,
  listAccounts,
  showAccount,
  createAccount,
  updateAccount,
};
