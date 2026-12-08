'use strict';

/** Productos, manifiestos y precios de planes (Fase 23, tarea 23.1). */
const productService = require('../services/product.service');
const manifestService = require('../services/product-manifest.service');
const priceService = require('../services/product-plan.service');
const { actorFromRequest } = require('../services/audit.service');
const { sendSuccess, sendCreated, sendPaginated } = require('../utils/response');

async function list(req, res) {
  const { rows, meta } = await productService.list(req.auth.companyId, req.validated);
  return sendPaginated(res, rows, meta);
}

async function show(req, res) {
  return sendSuccess(res, await productService.getById(req.auth.companyId, req.validated.id));
}

async function create(req, res) {
  return sendCreated(res, await productService.create(req.auth.companyId, req.validated, actorFromRequest(req)));
}

async function update(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await productService.update(req.auth.companyId, id, data, actorFromRequest(req)));
}

/* ------------------------------ manifiestos ------------------------------ */

async function listManifests(req, res) {
  const { id, ...filters } = req.validated;
  const { rows, meta } = await manifestService.list(req.auth.companyId, id, filters);
  return sendPaginated(res, rows, meta);
}

async function showManifest(req, res) {
  return sendSuccess(res, await manifestService.getById(req.auth.companyId, req.validated.id, req.validated.manifestId));
}

/** POST /products/:id/manifests — subir nexcore.manifest.json (201 si es nuevo, 200 si ya se conocía). */
async function uploadManifest(req, res) {
  const result = await manifestService.receive(req.auth.companyId, req.validated.id, req.validated.manifest, {
    source: 'upload',
    actor: actorFromRequest(req),
  });
  return result.isNew ? sendCreated(res, result) : sendSuccess(res, result);
}

/* ------------------------------ precios ------------------------------ */

async function listPrices(req, res) {
  const { id, ...filters } = req.validated;
  return sendSuccess(res, await priceService.list(req.auth.companyId, id, filters));
}

async function createPrice(req, res) {
  const { id, ...data } = req.validated;
  return sendCreated(res, await priceService.create(req.auth.companyId, id, data, actorFromRequest(req)));
}

async function updatePrice(req, res) {
  const { id, priceId, ...data } = req.validated;
  return sendSuccess(res, await priceService.update(req.auth.companyId, id, priceId, data, actorFromRequest(req)));
}

module.exports = { list, show, create, update, listManifests, showManifest, uploadManifest, listPrices, createPrice, updatePrice };
