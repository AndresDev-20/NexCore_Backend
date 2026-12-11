'use strict';

/**
 * Ganancia de NexCoffe (Fase 35), en moneda base y solo lo VIGENTE:
 *
 *   ganancia = ventas netas − (inversiones y gastos + recolección)
 *
 * - Recolección = lo que se debe por los pesajes (kilos × precio), pagado o
 *   no: es costo desde que se recoge. «Por pagar» = lo que falta pagar.
 * - Por año (fecha de cada venta, inversión o pesaje) y desde el inicio.
 * - Costo por kilo y por arroba de café seco = costos ÷ kilos secos que han
 *   entrado a la bodega (sin entradas: null).
 */
const { QueryTypes } = require('sequelize');
const { sequelize } = require('../api/models');
const { addDecimal, subtractDecimal, compareDecimal, divideDecimal, multiplyDecimal, normalizeDecimal } = require('../utils/decimal');
const { KILOS_PER_UNIT } = require('../constants/coffee');
const sales = require('./coffee-sales.service');

const money = (v) => normalizeDecimal(v ?? '0', 2);
const select = (sql, replacements) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });

async function results(companyId) {
  const [investmentRows, weighingRows, saleRows, stock, pickers] = await Promise.all([
    select(
      `SELECT YEAR(investment_date) AS year, SUM(amount_base) AS amount FROM coffee_investments
        WHERE company_id = :companyId AND kind = 'investment' AND status = 'confirmed' GROUP BY year`,
      { companyId }
    ),
    select(
      `SELECT YEAR(weigh_date) AS year, SUM(kilos) AS kilos, SUM(amount) AS amount,
              SUM(CASE WHEN payroll_id IS NULL THEN amount ELSE 0 END) AS unpaid
         FROM coffee_weighings WHERE company_id = :companyId GROUP BY year`,
      { companyId }
    ),
    select(
      `SELECT YEAR(sale_date) AS year, SUM(amount_base) AS amount, SUM(kilos) AS kilos FROM coffee_sales
        WHERE company_id = :companyId AND kind = 'sale' AND status = 'confirmed' GROUP BY year`,
      { companyId }
    ),
    sales.stock(companyId),
    select(`SELECT COUNT(*) AS n FROM coffee_pickers WHERE company_id = :companyId AND is_active = 1`, { companyId }),
  ]);

  const years = new Map();
  const yearRow = (year) => {
    const key = Number(year);
    if (!years.has(key)) years.set(key, { year: key, sales: '0.00', investments: '0.00', picking: '0.00', costs: '0.00', profit: '0.00', kilosPicked: '0.00', kilosSold: '0.000' });
    return years.get(key);
  };
  for (const r of investmentRows) yearRow(r.year).investments = money(r.amount);
  for (const r of weighingRows) Object.assign(yearRow(r.year), { picking: money(r.amount), kilosPicked: money(r.kilos) });
  for (const r of saleRows) Object.assign(yearRow(r.year), { sales: money(r.amount), kilosSold: normalizeDecimal(r.kilos ?? '0', 3) });
  const byYear = [...years.values()].sort((a, b) => b.year - a.year);
  for (const y of byYear) {
    y.costs = addDecimal(y.investments, y.picking);
    y.profit = subtractDecimal(y.sales, y.costs);
  }

  const sum = (field, scale = 2) => byYear.reduce((acc, y) => addDecimal(acc, y[field], scale), scale === 3 ? '0.000' : '0.00');
  const totalCosts = sum('costs');
  const produced = stock.producedKilos;
  const costPerKilo = compareDecimal(produced, '0', 3) > 0 ? divideDecimal(totalCosts, produced, { aScale: 2, bScale: 3, resultScale: 2 }) : null;

  return {
    totals: {
      sales: sum('sales'),
      investments: sum('investments'),
      picking: sum('picking'),
      costs: totalCosts,
      profit: subtractDecimal(sum('sales'), totalCosts),
      kilosPicked: sum('kilosPicked'),
      kilosSold: sum('kilosSold', 3),
      owedToPickers: weighingRows.reduce((acc, r) => addDecimal(acc, money(r.unpaid)), '0.00'),
      activePickers: Number(pickers[0]?.n ?? 0),
      costPerDryKilo: costPerKilo,
      costPerArroba: costPerKilo ? multiplyDecimal(costPerKilo, KILOS_PER_UNIT.arroba, { aScale: 2, bScale: 3, resultScale: 2 }) : null,
    },
    stock,
    byYear,
  };
}

module.exports = { results };
