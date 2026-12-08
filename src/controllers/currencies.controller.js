'use strict';

const currencyService = require('../services/currency.service');
const exchangeRateService = require('../services/exchange-rate.service');
const { actorFromRequest } = require('../services/audit.service');
const { sendSuccess, sendCreated, sendPaginated } = require('../utils/response');

/** GET /currencies */
async function list(req, res) {
  return sendSuccess(res, await currencyService.listCompanyCurrencies(req.auth.companyId));
}

/** GET /currencies/catalog */
async function catalog(req, res) {
  return sendSuccess(res, currencyService.listCatalog());
}

/** PATCH /currencies/:code  { isActive } */
async function setActive(req, res) {
  const { code, isActive } = req.validated;
  const currency = await currencyService.setCurrencyActive(
    req.auth.companyId,
    code,
    isActive,
    actorFromRequest(req)
  );
  return sendSuccess(res, currency);
}

/** GET /exchange-rates */
async function listRates(req, res) {
  const { rows, meta } = await exchangeRateService.list(req.auth.companyId, req.validated);
  return sendPaginated(res, rows, meta);
}

/** GET /exchange-rates/effective?currency=USD&date=AAAA-MM-DD */
async function effectiveRate(req, res) {
  const { currency, date } = req.validated;
  return sendSuccess(res, await exchangeRateService.getEffectiveRate(req.auth.companyId, currency, date));
}

/** POST /exchange-rates */
async function createRate(req, res) {
  const rate = await exchangeRateService.create(req.auth.companyId, req.validated, actorFromRequest(req));
  return sendCreated(res, rate);
}

/** PATCH /exchange-rates/:id */
async function updateRate(req, res) {
  const { id, ...data } = req.validated;
  const rate = await exchangeRateService.update(req.auth.companyId, id, data, actorFromRequest(req));
  return sendSuccess(res, rate);
}

module.exports = { list, catalog, setActive, listRates, effectiveRate, createRate, updateRate };
