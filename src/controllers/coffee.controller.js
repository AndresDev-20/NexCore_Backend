'use strict';

/** NexCoffe (Fase 34): panel, lotes, inversiones y plan de labores. */
const lots = require('../services/coffee-lot.service');
const investments = require('../services/coffee-investment.service');
const plans = require('../services/coffee-care-plan.service');
const panelService = require('../services/coffee-panel.service');
const { hasPermission } = require('../middlewares/authorize');
const { actorFromRequest } = require('../services/audit.service');
const { sendSuccess, sendCreated, sendPaginated } = require('../utils/response');

const company = (req) => req.auth.companyId;
const split = (req) => {
  const { id, ...data } = req.validated;
  return [id, data];
};

async function panel(req, res) {
  return sendSuccess(res, await panelService.panel(company(req)));
}

async function lookups(req, res) {
  const canInvest = await hasPermission(req, 'coffee.invest');
  return sendSuccess(res, await panelService.lookups(company(req), { canInvest }));
}

/* lotes */
const listLots = async (req, res) => sendSuccess(res, await lots.list(company(req), req.validated));
const showLot = async (req, res) => sendSuccess(res, await lots.getById(company(req), req.validated.id));
const createLot = async (req, res) => sendCreated(res, await lots.create(company(req), req.validated, actorFromRequest(req)));
async function updateLot(req, res) {
  const [id, data] = split(req);
  return sendSuccess(res, await lots.update(company(req), id, data, actorFromRequest(req)));
}
const removeLot = async (req, res) => sendSuccess(res, await lots.remove(company(req), req.validated.id, actorFromRequest(req)));

/* inversiones */
async function listInvestments(req, res) {
  const { rows, meta } = await investments.list(company(req), req.validated);
  return sendPaginated(res, rows, meta);
}
const showInvestment = async (req, res) => sendSuccess(res, await investments.getById(company(req), req.validated.id));
const createInvestment = async (req, res) => sendCreated(res, await investments.create(company(req), req.validated, actorFromRequest(req)));
async function updateInvestment(req, res) {
  const [id, data] = split(req);
  return sendSuccess(res, await investments.update(company(req), id, data, actorFromRequest(req)));
}
async function voidInvestment(req, res) {
  const [id, data] = split(req);
  return sendSuccess(res, await investments.voidInvestment(company(req), id, data, actorFromRequest(req)));
}

/* plan de labores */
const listPlans = async (req, res) => sendSuccess(res, await plans.list(company(req), req.validated));
const createPlan = async (req, res) => sendCreated(res, await plans.create(company(req), req.validated, actorFromRequest(req)));
async function updatePlan(req, res) {
  const [id, data] = split(req);
  return sendSuccess(res, await plans.update(company(req), id, data, actorFromRequest(req)));
}
const removePlan = async (req, res) => sendSuccess(res, await plans.remove(company(req), req.validated.id, actorFromRequest(req)));

module.exports = {
  panel,
  lookups,
  listLots,
  showLot,
  createLot,
  updateLot,
  removeLot,
  listInvestments,
  showInvestment,
  createInvestment,
  updateInvestment,
  voidInvestment,
  listPlans,
  createPlan,
  updatePlan,
  removePlan,
};
