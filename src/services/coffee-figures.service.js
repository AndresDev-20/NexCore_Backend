'use strict';

/**
 * Cifras compartidas de NexCoffe (Fase 34): edad y etapa de un lote y lo
 * invertido por lote, con la parte que le toca de lo invertido en toda la
 * finca (repartida según sus árboles).
 *
 * Lo invertido es lo VIGENTE: las inversiones confirmadas (las anuladas ya no
 * cuentan; su compensatorio solo sirve para la caja de la fecha de anulación).
 */
const { QueryTypes } = require('sequelize');
const { sequelize } = require('../api/models');
const { addMonths, daysBetween } = require('../utils/dates');
const { addDecimal, normalizeDecimal, toUnits, fromUnits } = require('../utils/decimal');
const { FLOWERING_SHARE } = require('../constants/coffee');

const money = (v) => normalizeDecimal(v ?? '0', 2);

/** Meses y días cumplidos entre dos fechas (from ≤ to). */
function monthsAndDays(from, to) {
  if (to < from) return { months: 0, days: 0 };
  let months = Math.max(0, (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7)));
  while (months > 0 && addMonths(from, months) > to) months -= 1;
  return { months, days: daysBetween(addMonths(from, months), to) };
}

/**
 * Edad, etapa y avance hacia la primera cosecha de un lote a la fecha `today`.
 * Etapas: levante (growing), primera floración (flowering, desde el 75 % del
 * tiempo a cosecha) y producción (producing, desde la primera cosecha).
 */
function lotAge(lot, today) {
  const { months, days } = monthsAndDays(lot.plantedOn, today);
  const harvestDate = addMonths(lot.plantedOn, lot.firstHarvestMonths);
  const totalDays = Math.max(1, daysBetween(lot.plantedOn, harvestDate));
  const elapsed = Math.max(0, daysBetween(lot.plantedOn, today));
  let stage = 'growing';
  if (today >= harvestDate) stage = 'producing';
  else if (months >= Math.floor(lot.firstHarvestMonths * FLOWERING_SHARE)) stage = 'flowering';
  return {
    months,
    days,
    totalDays: elapsed,
    stage,
    firstHarvestDate: harvestDate,
    daysToHarvest: Math.max(0, daysBetween(today, harvestDate)),
    // Avance entero 0–100 (para la mata que crece en el panel).
    progress: Math.min(100, Math.floor((elapsed * 100) / totalDays)),
  };
}

/** Lo invertido VIGENTE por lote (en moneda base). La clave null es «toda la finca». */
async function investedByLot(companyId, { transaction } = {}) {
  const rows = await sequelize.query(
    `SELECT lot_id AS lotId, COUNT(*) AS count, SUM(amount_base) AS amountBase
       FROM coffee_investments
      WHERE company_id = :companyId AND kind = 'investment' AND status = 'confirmed'
      GROUP BY lot_id`,
    { replacements: { companyId }, type: QueryTypes.SELECT, transaction }
  );
  return new Map(rows.map((r) => [r.lotId ?? null, { count: Number(r.count), amountBase: money(r.amountBase) }]));
}

/**
 * Reparte `amount` entre los lotes según sus árboles (en centavos exactos: el
 * último lote recibe lo que sobra del redondeo). Devuelve Map id → importe.
 */
function splitByTrees(amount, lots) {
  const shares = new Map(lots.map((l) => [l.id, '0.00']));
  const totalTrees = lots.reduce((n, l) => n + BigInt(l.trees), 0n);
  if (!lots.length || totalTrees === 0n) return shares;
  const units = toUnits(money(amount), 2);
  let given = 0n;
  lots.forEach((lot, index) => {
    const part = index === lots.length - 1 ? units - given : (units * BigInt(lot.trees)) / totalTrees;
    given += part;
    shares.set(lot.id, fromUnits(part, 2));
  });
  return shares;
}

/**
 * Inversión de cada lote: directa, su parte de lo de toda la finca y el total,
 * con el costo por árbol. Lo de toda la finca se reparte entre los lotes que
 * no están retirados.
 */
function figuresByLot(lots, invested) {
  const farm = invested.get(null)?.amountBase ?? '0.00';
  const sharing = lots.filter((l) => l.status !== 'retired');
  const shares = splitByTrees(farm, sharing);
  return new Map(
    lots.map((lot) => {
      const direct = invested.get(lot.id)?.amountBase ?? '0.00';
      const farmShare = shares.get(lot.id) ?? '0.00';
      const total = addDecimal(direct, farmShare);
      const perTree = lot.trees > 0 ? fromUnits((toUnits(total, 2) + BigInt(lot.trees) / 2n) / BigInt(lot.trees), 2) : '0.00';
      return [lot.id, { count: invested.get(lot.id)?.count ?? 0, direct, farmShare, total, perTree }];
    })
  );
}

module.exports = { monthsAndDays, lotAge, investedByLot, splitByTrees, figuresByLot, money };
