'use strict';

/** NexCoffe (Fases 34 y 35): panel, lotes, inversiones, plan de labores, cosecha, planillas, bodega y ventas. */
const lots = require('../services/coffee-lot.service');
const investments = require('../services/coffee-investment.service');
const plans = require('../services/coffee-care-plan.service');
const panelService = require('../services/coffee-panel.service');
const harvest = require('../services/coffee-harvest.service');
const payrolls = require('../services/coffee-payroll.service');
const sales = require('../services/coffee-sales.service');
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
  const [canInvest, canSell, canHarvest] = await Promise.all(['coffee.invest', 'coffee.sell', 'coffee.harvest'].map((key) => hasPermission(req, key)));
  return sendSuccess(res, await panelService.lookups(company(req), { canInvest, canSell, canHarvest }));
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

/* recolectores, precio y pesajes (Fase 35) */
const listPickers = async (req, res) => sendSuccess(res, await harvest.listPickers(company(req), req.validated));
const showPicker = async (req, res) => sendSuccess(res, await harvest.getPicker(company(req), req.validated.id));
const createPicker = async (req, res) => sendCreated(res, await harvest.createPicker(company(req), req.validated, actorFromRequest(req)));
async function updatePicker(req, res) {
  const [id, data] = split(req);
  return sendSuccess(res, await harvest.updatePicker(company(req), id, data, actorFromRequest(req)));
}
async function removePicker(req, res) {
  await harvest.removePicker(company(req), req.validated.id, actorFromRequest(req));
  return sendSuccess(res, { deleted: true });
}
const listPrices = async (req, res) => sendSuccess(res, await harvest.listPrices(company(req)));
const createPrice = async (req, res) => sendCreated(res, await harvest.createPrice(company(req), req.validated, actorFromRequest(req)));
async function removePrice(req, res) {
  await harvest.removePrice(company(req), req.validated.id, actorFromRequest(req));
  return sendSuccess(res, { deleted: true });
}
const listWeighings = async (req, res) => sendSuccess(res, await harvest.listWeighings(company(req), req.validated));
const createWeighing = async (req, res) => sendCreated(res, await harvest.createWeighing(company(req), req.validated, actorFromRequest(req)));
async function updateWeighing(req, res) {
  const [id, data] = split(req);
  return sendSuccess(res, await harvest.updateWeighing(company(req), id, data, actorFromRequest(req)));
}
async function removeWeighing(req, res) {
  await harvest.removeWeighing(company(req), req.validated.id, actorFromRequest(req));
  return sendSuccess(res, { deleted: true });
}
const week = async (req, res) => sendSuccess(res, await harvest.week(company(req), req.validated));

/* planillas (Fase 35) */
async function listPayrolls(req, res) {
  const { rows, meta } = await payrolls.list(company(req), req.validated);
  return sendPaginated(res, rows, meta);
}
const showPayroll = async (req, res) => sendSuccess(res, await payrolls.getById(company(req), req.validated.id));
const createPayroll = async (req, res) => sendCreated(res, await payrolls.create(company(req), req.validated, actorFromRequest(req)));
async function updatePayroll(req, res) {
  const [id, data] = split(req);
  return sendSuccess(res, await payrolls.update(company(req), id, data, actorFromRequest(req)));
}
async function voidPayroll(req, res) {
  const [id, data] = split(req);
  return sendSuccess(res, await payrolls.voidPayroll(company(req), id, data, actorFromRequest(req)));
}

/* bodega y ventas (Fase 35) */
const stock = async (req, res) => sendSuccess(res, await sales.stock(company(req)));
const listBatches = async (req, res) => sendSuccess(res, await sales.listBatches(company(req), req.validated));
const createBatch = async (req, res) => sendCreated(res, await sales.createBatch(company(req), req.validated, actorFromRequest(req)));
async function updateBatch(req, res) {
  const [id, data] = split(req);
  return sendSuccess(res, await sales.updateBatch(company(req), id, data, actorFromRequest(req)));
}
async function removeBatch(req, res) {
  await sales.removeBatch(company(req), req.validated.id, actorFromRequest(req));
  return sendSuccess(res, { deleted: true });
}
async function listSales(req, res) {
  const { rows, meta } = await sales.listSales(company(req), req.validated);
  return sendPaginated(res, rows, meta);
}
const showSale = async (req, res) => sendSuccess(res, await sales.getSale(company(req), req.validated.id));
const createSale = async (req, res) => sendCreated(res, await sales.createSale(company(req), req.validated, actorFromRequest(req)));
async function updateSale(req, res) {
  const [id, data] = split(req);
  return sendSuccess(res, await sales.updateSale(company(req), id, data, actorFromRequest(req)));
}
async function voidSale(req, res) {
  const [id, data] = split(req);
  return sendSuccess(res, await sales.voidSale(company(req), id, data, actorFromRequest(req)));
}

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
  listPickers,
  showPicker,
  createPicker,
  updatePicker,
  removePicker,
  listPrices,
  createPrice,
  removePrice,
  listWeighings,
  createWeighing,
  updateWeighing,
  removeWeighing,
  week,
  listPayrolls,
  showPayroll,
  createPayroll,
  updatePayroll,
  voidPayroll,
  stock,
  listBatches,
  createBatch,
  updateBatch,
  removeBatch,
  listSales,
  showSale,
  createSale,
  updateSale,
  voidSale,
};
