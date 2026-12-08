'use strict';

const categoryService = require('../services/category.service');
const paymentMethodService = require('../services/payment-method.service');
const { actorFromRequest } = require('../services/audit.service');
const { sendSuccess, sendCreated } = require('../utils/response');

/* ---------- Categorías ---------- */

/** GET /categories?type=income|expense&includeInactive=true */
async function listCategories(req, res) {
  return sendSuccess(res, await categoryService.listTree(req.auth.companyId, req.validated));
}

/** POST /categories */
async function createCategory(req, res) {
  const category = await categoryService.create(req.auth.companyId, req.validated, actorFromRequest(req));
  return sendCreated(res, category);
}

/** PATCH /categories/:id */
async function updateCategory(req, res) {
  const { id, ...data } = req.validated;
  const category = await categoryService.update(req.auth.companyId, id, data, actorFromRequest(req));
  return sendSuccess(res, category);
}

/* ---------- Métodos de pago ---------- */

/** GET /payment-methods?includeInactive=true */
async function listPaymentMethods(req, res) {
  return sendSuccess(res, await paymentMethodService.list(req.auth.companyId, req.validated));
}

/** POST /payment-methods */
async function createPaymentMethod(req, res) {
  const method = await paymentMethodService.create(req.auth.companyId, req.validated, actorFromRequest(req));
  return sendCreated(res, method);
}

/** PATCH /payment-methods/:id */
async function updatePaymentMethod(req, res) {
  const { id, ...data } = req.validated;
  const method = await paymentMethodService.update(req.auth.companyId, id, data, actorFromRequest(req));
  return sendSuccess(res, method);
}

module.exports = {
  listCategories,
  createCategory,
  updateCategory,
  listPaymentMethods,
  createPaymentMethod,
  updatePaymentMethod,
};
