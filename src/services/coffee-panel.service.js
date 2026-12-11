'use strict';

/**
 * Panel de NexCoffe (Fase 34) y listas para sus formularios.
 *
 * Panel (todo en moneda base, solo lo VIGENTE: sin anuladas):
 * - total invertido desde el inicio, número de inversiones, árboles, costo por
 *   árbol y área;
 * - por lote (directo + su parte de lo de toda la finca, según árboles), por
 *   labor, por origen del dinero (cuánto puso Nexoon) y por mes;
 * - el lote que primero llega a cosecha, las próximas labores del plan y las
 *   últimas inversiones;
 * - Fase 35: cosecha, bodega, ventas y ganancia (coffee-results.service).
 */
const { Op, QueryTypes } = require('sequelize');
const { sequelize, CoffeeLot, FinancialAccount } = require('../api/models');
const { tenantWhere } = require('../utils/tenant');
const { addDecimal, compareDecimal, toUnits, fromUnits } = require('../utils/decimal');
const { addMonths } = require('../utils/dates');
const { today } = require('./finance-document.helpers');
const { lotAge, investedByLot, figuresByLot, money } = require('./coffee-figures.service');
const carePlans = require('./coffee-care-plan.service');
const investments = require('./coffee-investment.service');
const { crmLookups } = require('./lookup.service');
const { results } = require('./coffee-results.service');
const { CoffeePicker } = require('../api/models');

/** Meses a mostrar en la gráfica (desde la primera inversión o siembra, con tope). */
const MAX_CHART_MONTHS = 36;

const select = (sql, replacements) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });

function monthsBetween(from, to) {
  const months = [];
  for (let cursor = `${from.slice(0, 7)}-01`; cursor.slice(0, 7) <= to.slice(0, 7); cursor = addMonths(cursor, 1)) months.push(cursor.slice(0, 7));
  return months;
}

async function panel(companyId) {
  const currentDay = await today(companyId);
  const [{ baseCurrency }, lots, invested, byActivity, byFunding, monthly, plans, recent, harvest] = await Promise.all([
    crmLookups(companyId),
    CoffeeLot.findAll({ where: tenantWhere(companyId), order: [['plantedOn', 'ASC'], ['name', 'ASC']] }),
    investedByLot(companyId),
    select(
      `SELECT activity_type AS activityType, COUNT(*) AS count, SUM(amount_base) AS amountBase FROM coffee_investments
        WHERE company_id = :companyId AND kind = 'investment' AND status = 'confirmed' GROUP BY activity_type`,
      { companyId }
    ),
    select(
      `SELECT funding_source AS fundingSource, COUNT(*) AS count, SUM(amount_base) AS amountBase FROM coffee_investments
        WHERE company_id = :companyId AND kind = 'investment' AND status = 'confirmed' GROUP BY funding_source`,
      { companyId }
    ),
    select(
      `SELECT DATE_FORMAT(investment_date, '%Y-%m') AS month, SUM(amount_base) AS amountBase FROM coffee_investments
        WHERE company_id = :companyId AND kind = 'investment' AND status = 'confirmed' GROUP BY month ORDER BY month`,
      { companyId }
    ),
    carePlans.list(companyId),
    investments.list(companyId, { limit: 6 }),
    results(companyId),
  ]);

  const figures = figuresByLot(lots, invested);
  const total = [...invested.values()].reduce((acc, v) => addDecimal(acc, v.amountBase), '0.00');
  const count = [...invested.values()].reduce((n, v) => n + v.count, 0);
  const activeLots = lots.filter((l) => l.status !== 'retired');
  const trees = activeLots.reduce((n, l) => n + l.trees, 0);
  const area = activeLots.reduce((acc, l) => (l.areaHectares ? addDecimal(acc, l.areaHectares, 4) : acc), '0.0000');

  const lotRows = lots.map((lot) => ({
    id: lot.id,
    code: lot.code,
    name: lot.name,
    variety: lot.variety,
    trees: lot.trees,
    plantedOn: lot.plantedOn,
    status: lot.status,
    age: lotAge(lot, currentDay),
    invested: figures.get(lot.id),
  }));

  // El lote activo más cercano a su primera cosecha (o el primero que ya produce).
  const nextHarvest = lotRows
    .filter((l) => l.status !== 'retired')
    .sort((a, b) => a.age.firstHarvestDate.localeCompare(b.age.firstHarvestDate))[0] ?? null;

  // Gráfica por mes: desde la primera inversión (o siembra), con tope de meses.
  const firstMonth = [monthly[0]?.month, lots[0]?.plantedOn?.slice(0, 7)].filter(Boolean).sort()[0] ?? currentDay.slice(0, 7);
  const start = addMonths(`${currentDay.slice(0, 7)}-01`, -(MAX_CHART_MONTHS - 1)).slice(0, 7);
  const months = monthsBetween(`${firstMonth > start ? firstMonth : start}-01`, currentDay);
  const byMonth = new Map(monthly.map((m) => [m.month, money(m.amountBase)]));
  let cumulative = monthly.filter((m) => m.month < months[0]).reduce((acc, m) => addDecimal(acc, money(m.amountBase)), '0.00');
  const monthRows = months.map((month) => {
    const amountBase = byMonth.get(month) ?? '0.00';
    cumulative = addDecimal(cumulative, amountBase);
    return { month, amountBase, cumulative };
  });

  const sorted = (rows, key) =>
    rows.map((r) => ({ [key]: r[key], count: Number(r.count), amountBase: money(r.amountBase) })).sort((a, b) => compareDecimal(b.amountBase, a.amountBase));
  const funding = sorted(byFunding, 'fundingSource');
  const fromNexoon = funding.filter((f) => f.fundingSource === 'account' || f.fundingSource === 'historic').reduce((acc, f) => addDecimal(acc, f.amountBase), '0.00');

  return {
    baseCurrency,
    date: currentDay,
    totals: {
      invested: total,
      count,
      lots: activeLots.length,
      trees,
      areaHectares: area === '0.0000' ? null : area,
      perTree: trees > 0 ? fromUnits((toUnits(total, 2) + BigInt(trees) / 2n) / BigInt(trees), 2) : '0.00',
      fromNexoon,
      farmWide: invested.get(null)?.amountBase ?? '0.00',
    },
    nextHarvest,
    lots: lotRows,
    byActivity: sorted(byActivity, 'activityType'),
    byFunding: funding,
    months: monthRows,
    nextLabors: plans.slice(0, 8),
    recentInvestments: recent.rows,
    harvest,
  };
}

/**
 * Listas para los formularios: lotes no retirados, monedas activas, cuentas
 * activas (con coffee.invest o coffee.sell) y recolectores activos (con
 * coffee.harvest o coffee.invest).
 */
async function lookups(companyId, { canInvest = false, canSell = false, canHarvest = false } = {}) {
  const withAccounts = canInvest || canSell;
  const withPickers = canHarvest || canInvest;
  const [{ baseCurrency, currencies }, lots, accounts, pickers] = await Promise.all([
    crmLookups(companyId),
    CoffeeLot.findAll({ where: tenantWhere(companyId, { status: { [Op.ne]: 'retired' } }), attributes: ['id', 'code', 'name', 'trees', 'status'], order: [['name', 'ASC']] }),
    withAccounts
      ? FinancialAccount.findAll({ where: tenantWhere(companyId, { isActive: true }), attributes: ['id', 'name', 'type', 'currencyCode', 'openingDate'], order: [['name', 'ASC']] })
      : [],
    withPickers ? CoffeePicker.findAll({ where: tenantWhere(companyId, { isActive: true }), attributes: ['id', 'name'], order: [['name', 'ASC']] }) : [],
  ]);
  return {
    baseCurrency,
    currencies,
    lots: lots.map((l) => ({ id: l.id, code: l.code, name: l.name, trees: l.trees, status: l.status })),
    ...(withAccounts ? { accounts: accounts.map((a) => ({ id: a.id, name: a.name, type: a.type, currencyCode: a.currencyCode, openingDate: a.openingDate })) } : {}),
    ...(withPickers ? { pickers: pickers.map((p) => ({ id: p.id, name: p.name })) } : {}),
  };
}

module.exports = { panel, lookups };
