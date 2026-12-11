'use strict';

/**
 * Cosecha de NexCoffe (Fase 35): recolectores, precio por kilo y pesajes.
 *
 * Reglas:
 * - Recolectores: lista propia (nombre único en la empresa). Uno con pesajes
 *   no se borra: se desactiva. Uno inactivo no recibe pesajes nuevos.
 * - Precio por kilo: vigente desde una fecha (una por fecha). El de un día es
 *   el último con fecha ≤ ese día.
 * - Pesaje: recolector, día (no futuro), momento (mediodía, tarde u otro),
 *   lote (opcional; no retirado) y kilos > 0. Guarda el precio vigente ese día
 *   (o el que se escriba) y lo que se le debe = kilos × precio, al centavo.
 *   Se puede anotar las veces que haga falta en el día: el día suma todos.
 * - Mientras no esté pagado se corrige o se borra (con auditoría). Pagado
 *   (con planilla) no se toca: para corregirlo se anula la planilla.
 */
const { Op, UniqueConstraintError } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, CoffeeLot, CoffeePayroll, CoffeePicker, CoffeePickingPrice, CoffeeWeighing, FinancialAccount } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { addDecimal, compareDecimal, multiplyDecimal, normalizeDecimal } = require('../utils/decimal');
const audit = require('./audit.service');
const currencyService = require('./currency.service');
const { today, invalid } = require('./finance-document.helpers');
const { weekStartOf, addDays } = require('./coffee-money.helpers');

const money = (v) => normalizeDecimal(v ?? '0', 2);
const kg = (v) => normalizeDecimal(v ?? '0', 2);
const blank = (v) => (v === undefined ? undefined : v === null || String(v).trim() === '' ? null : String(v).trim());
const likeOf = (text) => `%${String(text).replace(/[%_\\]/g, '\\$&')}%`;

/* ------------------------------ Recolectores ------------------------------ */

function serializePicker(p, stats) {
  return {
    id: p.id,
    name: p.name,
    documentNumber: p.documentNumber,
    phone: p.phone,
    isActive: p.isActive,
    notes: p.notes,
    createdAt: p.createdAt,
    ...(stats ? { stats } : {}),
  };
}

/** Kilos y plata de cada recolector: todo lo anotado y lo que falta pagar. */
async function pickerStats(companyId, pickerIds) {
  if (!pickerIds.length) return new Map();
  const rows = await CoffeeWeighing.findAll({
    where: { companyId, pickerId: pickerIds },
    attributes: [
      'pickerId',
      [sequelize.fn('SUM', sequelize.col('kilos')), 'kilos'],
      [sequelize.fn('SUM', sequelize.col('amount')), 'amount'],
      [sequelize.literal('SUM(CASE WHEN payroll_id IS NULL THEN kilos ELSE 0 END)'), 'unpaidKilos'],
      [sequelize.literal('SUM(CASE WHEN payroll_id IS NULL THEN amount ELSE 0 END)'), 'unpaidAmount'],
      [sequelize.fn('MAX', sequelize.col('weigh_date')), 'lastWeighDate'],
    ],
    group: ['pickerId'],
    raw: true,
  });
  return new Map(
    rows.map((r) => [r.pickerId, { kilos: kg(r.kilos), amount: money(r.amount), unpaidKilos: kg(r.unpaidKilos), unpaidAmount: money(r.unpaidAmount), lastWeighDate: r.lastWeighDate }])
  );
}

const EMPTY_STATS = { kilos: '0.00', amount: '0.00', unpaidKilos: '0.00', unpaidAmount: '0.00', lastWeighDate: null };

async function listPickers(companyId, filters = {}) {
  const where = tenantWhere(companyId);
  if (!filters.includeInactive) where.isActive = true;
  if (filters.search) {
    const like = likeOf(filters.search);
    where[Op.or] = [{ name: { [Op.like]: like } }, { documentNumber: { [Op.like]: like } }, { phone: { [Op.like]: like } }];
  }
  const pickers = await CoffeePicker.findAll({ where, order: [['isActive', 'DESC'], ['name', 'ASC']] });
  const stats = await pickerStats(companyId, pickers.map((p) => p.id));
  return pickers.map((p) => serializePicker(p, stats.get(p.id) ?? EMPTY_STATS));
}

async function getPicker(companyId, id) {
  const picker = await findInCompany(CoffeePicker, companyId, id, { notFoundMessage: 'Recolector no encontrado' });
  const stats = await pickerStats(companyId, [picker.id]);
  return serializePicker(picker, stats.get(picker.id) ?? EMPTY_STATS);
}

const PICKER_FIELDS = ['name', 'documentNumber', 'phone', 'isActive', 'notes'];
const pickerSnapshot = (p) => Object.fromEntries(PICKER_FIELDS.map((f) => [f, p[f] ?? null]));

function pickerValues(data) {
  const values = {};
  if (data.name !== undefined) values.name = String(data.name).trim();
  for (const field of ['documentNumber', 'phone', 'notes']) if (data[field] !== undefined) values[field] = blank(data[field]);
  if (data.isActive !== undefined) values.isActive = Boolean(data.isActive);
  return values;
}

const duplicateName = (name) => invalid('name', `Ya hay un recolector llamado ${name}`);

async function createPicker(companyId, data, actor) {
  try {
    return await sequelize.transaction(async (transaction) => {
      const picker = await CoffeePicker.create({ companyId, isActive: true, ...pickerValues(data), createdByUserId: actor.userId ?? null }, { transaction });
      await audit.record({ ...actor, action: 'coffee_picker.created', entityType: 'coffee_picker', entityId: picker.id, newValues: pickerSnapshot(picker) }, transaction);
      return serializePicker(picker, EMPTY_STATS);
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw duplicateName(String(data.name).trim());
    throw error;
  }
}

async function updatePicker(companyId, id, data, actor) {
  try {
    await sequelize.transaction(async (transaction) => {
      const picker = await findInCompany(CoffeePicker, companyId, id, { lock: transaction.LOCK.UPDATE, transaction, notFoundMessage: 'Recolector no encontrado' });
      const before = pickerSnapshot(picker);
      await picker.update(pickerValues(data), { transaction });
      const after = pickerSnapshot(picker);
      const changed = PICKER_FIELDS.filter((f) => String(before[f] ?? '') !== String(after[f] ?? ''));
      if (changed.length) {
        await audit.record(
          {
            ...actor,
            action: 'coffee_picker.updated',
            entityType: 'coffee_picker',
            entityId: picker.id,
            oldValues: Object.fromEntries(changed.map((f) => [f, before[f]])),
            newValues: Object.fromEntries(changed.map((f) => [f, after[f]])),
          },
          transaction
        );
      }
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw duplicateName(String(data.name).trim());
    throw error;
  }
  return getPicker(companyId, id);
}

async function removePicker(companyId, id, actor) {
  await sequelize.transaction(async (transaction) => {
    const picker = await findInCompany(CoffeePicker, companyId, id, { lock: transaction.LOCK.UPDATE, transaction, notFoundMessage: 'Recolector no encontrado' });
    const weighings = await CoffeeWeighing.count({ where: { companyId, pickerId: picker.id }, transaction });
    if (weighings) throw AppError.conflict(`${picker.name} tiene ${weighings} pesaje(s): desactívalo en vez de eliminarlo`);
    await audit.record({ ...actor, action: 'coffee_picker.deleted', entityType: 'coffee_picker', entityId: picker.id, oldValues: pickerSnapshot(picker) }, transaction);
    await picker.destroy({ transaction });
  });
}

/* ---------------------------- Precio por kilo ---------------------------- */

const serializePrice = (p) => ({ id: p.id, effectiveFrom: p.effectiveFrom, pricePerKg: p.pricePerKg, notes: p.notes, createdAt: p.createdAt });

async function listPrices(companyId) {
  const [rows, currentDay] = await Promise.all([CoffeePickingPrice.findAll({ where: tenantWhere(companyId), order: [['effectiveFrom', 'DESC']] }), today(companyId)]);
  const current = rows.find((r) => r.effectiveFrom <= currentDay) ?? null;
  return { rows: rows.map(serializePrice), current: current ? serializePrice(current) : null, date: currentDay };
}

/** Precio vigente un día (null si no hay ninguno desde antes). */
async function priceOn(companyId, date, transaction) {
  const row = await CoffeePickingPrice.findOne({ where: tenantWhere(companyId, { effectiveFrom: { [Op.lte]: date } }), order: [['effectiveFrom', 'DESC']], transaction });
  return row ? row.pricePerKg : null;
}

async function createPrice(companyId, data, actor) {
  try {
    return await sequelize.transaction(async (transaction) => {
      const effectiveFrom = data.effectiveFrom ?? (await today(companyId, transaction));
      const pricePerKg = money(data.pricePerKg);
      if (compareDecimal(pricePerKg, '0') <= 0) throw invalid('pricePerKg', 'El precio debe ser mayor que cero');
      const price = await CoffeePickingPrice.create({ companyId, effectiveFrom, pricePerKg, notes: blank(data.notes) ?? null, createdByUserId: actor.userId ?? null }, { transaction });
      await audit.record(
        { ...actor, action: 'coffee_picking_price.created', entityType: 'coffee_picking_price', entityId: price.id, newValues: { effectiveFrom, pricePerKg, notes: price.notes } },
        transaction
      );
      return serializePrice(price);
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw invalid('effectiveFrom', 'Ya hay un precio desde esa fecha: elimínalo o elige otra fecha');
    throw error;
  }
}

/** Quitar un precio no cambia los pesajes ya anotados (guardan su precio). */
async function removePrice(companyId, id, actor) {
  await sequelize.transaction(async (transaction) => {
    const price = await findInCompany(CoffeePickingPrice, companyId, id, { lock: transaction.LOCK.UPDATE, transaction, notFoundMessage: 'Precio no encontrado' });
    await audit.record(
      { ...actor, action: 'coffee_picking_price.deleted', entityType: 'coffee_picking_price', entityId: price.id, oldValues: { effectiveFrom: price.effectiveFrom, pricePerKg: price.pricePerKg } },
      transaction
    );
    await price.destroy({ transaction });
  });
}

/* -------------------------------- Pesajes -------------------------------- */

const weighingIncludes = [
  { model: CoffeePicker, as: 'picker', attributes: ['id', 'name'] },
  { model: CoffeeLot, as: 'lot', attributes: ['id', 'code', 'name'] },
  { model: CoffeePayroll, as: 'payroll', attributes: ['id', 'code', 'payDate', 'status'] },
];

function serializeWeighing(w) {
  return {
    id: w.id,
    picker: w.picker ? { id: w.picker.id, name: w.picker.name } : null,
    lot: w.lot ? { id: w.lot.id, code: w.lot.code, name: w.lot.name } : null,
    weighDate: w.weighDate,
    slot: w.slot,
    kilos: w.kilos,
    pricePerKg: w.pricePerKg,
    amount: w.amount,
    paid: Boolean(w.payrollId),
    payroll: w.payroll ? { id: w.payroll.id, code: w.payroll.code, payDate: w.payroll.payDate } : null,
    notes: w.notes,
    createdAt: w.createdAt,
    updatedAt: w.updatedAt,
  };
}

const WEIGHING_FIELDS = ['pickerId', 'lotId', 'weighDate', 'slot', 'kilos', 'pricePerKg', 'amount', 'notes'];
const weighingSnapshot = (w) => Object.fromEntries(WEIGHING_FIELDS.map((f) => [f, w[f] ?? null]));

/** Filtros: date (un día) o dateFrom/dateTo, pickerId, lotId ('farm' = sin lote), paid (true/false). */
function weighingWhere(companyId, filters) {
  const where = tenantWhere(companyId);
  if (filters.date) where.weighDate = filters.date;
  else if (filters.dateFrom || filters.dateTo) {
    where.weighDate = { ...(filters.dateFrom ? { [Op.gte]: filters.dateFrom } : {}), ...(filters.dateTo ? { [Op.lte]: filters.dateTo } : {}) };
  }
  if (filters.pickerId) where.pickerId = filters.pickerId;
  if (filters.lotId === 'farm') where.lotId = null;
  else if (filters.lotId) where.lotId = filters.lotId;
  if (filters.paid === true || filters.paid === 'true') where.payrollId = { [Op.ne]: null };
  if (filters.paid === false || filters.paid === 'false') where.payrollId = null;
  return where;
}

const MAX_WEIGHINGS = 2000;

async function listWeighings(companyId, filters = {}) {
  const rows = await CoffeeWeighing.findAll({
    where: weighingWhere(companyId, filters),
    include: weighingIncludes,
    order: [['weighDate', 'DESC'], ['createdAt', 'DESC']],
    limit: MAX_WEIGHINGS,
  });
  const totals = rows.reduce(
    (acc, w) => ({
      count: acc.count + 1,
      kilos: addDecimal(acc.kilos, w.kilos),
      amount: addDecimal(acc.amount, w.amount),
      unpaidAmount: w.payrollId ? acc.unpaidAmount : addDecimal(acc.unpaidAmount, w.amount),
    }),
    { count: 0, kilos: '0.00', amount: '0.00', unpaidAmount: '0.00' }
  );
  return { rows: rows.map(serializeWeighing), totals, truncated: rows.length === MAX_WEIGHINGS };
}

async function activePicker(companyId, pickerId, transaction) {
  const picker = await CoffeePicker.findOne({ where: tenantWhere(companyId, { id: pickerId }), transaction });
  if (!picker) throw invalid('pickerId', 'El recolector no existe');
  if (!picker.isActive) throw invalid('pickerId', `${picker.name} está inactivo`);
  return picker;
}

async function lotFor(companyId, lotId, transaction) {
  if (!lotId) return null;
  const lot = await CoffeeLot.findOne({ where: tenantWhere(companyId, { id: lotId }), transaction });
  if (!lot) throw invalid('lotId', 'El lote no existe');
  if (lot.status === 'retired') throw invalid('lotId', `El lote ${lot.name} está retirado`);
  return lot;
}

async function resolvePrice(companyId, date, manual, transaction) {
  if (manual !== undefined && manual !== null && manual !== '') {
    const price = money(manual);
    if (compareDecimal(price, '0') <= 0) throw invalid('pricePerKg', 'El precio debe ser mayor que cero');
    return price;
  }
  const price = await priceOn(companyId, date, transaction);
  if (!price) throw invalid('pricePerKg', `No hay precio por kilo vigente el ${date}: configúralo en la cosecha o escríbelo en el pesaje`);
  return price;
}

function positiveKilos(value) {
  const kilos = kg(value);
  if (compareDecimal(kilos, '0') <= 0) throw invalid('kilos', 'Los kilos deben ser mayores que cero');
  return kilos;
}

const amountOf = (kilos, price) => multiplyDecimal(kilos, price, { aScale: 2, bScale: 2, resultScale: 2 });

async function presentWeighing(weighing, transaction) {
  await weighing.reload({ include: weighingIncludes, transaction });
  return serializeWeighing(weighing);
}

/** data: { pickerId, weighDate?, slot?, lotId?, kilos, pricePerKg?, notes? } */
async function createWeighing(companyId, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const picker = await activePicker(companyId, data.pickerId, transaction);
    const lot = await lotFor(companyId, data.lotId, transaction);
    const currentDay = await today(companyId, transaction);
    const weighDate = data.weighDate ?? currentDay;
    if (weighDate > currentDay) throw invalid('weighDate', 'La fecha no puede ser futura');
    const kilos = positiveKilos(data.kilos);
    const pricePerKg = await resolvePrice(companyId, weighDate, data.pricePerKg, transaction);

    const weighing = await CoffeeWeighing.create(
      {
        companyId,
        pickerId: picker.id,
        lotId: lot?.id ?? null,
        weighDate,
        slot: data.slot ?? 'other',
        kilos,
        pricePerKg,
        amount: amountOf(kilos, pricePerKg),
        notes: blank(data.notes) ?? null,
        createdByUserId: actor.userId ?? null,
      },
      { transaction }
    );
    await audit.record({ ...actor, action: 'coffee_weighing.created', entityType: 'coffee_weighing', entityId: weighing.id, newValues: weighingSnapshot(weighing) }, transaction);
    return presentWeighing(weighing, transaction);
  });
}

async function unpaidWeighing(companyId, id, transaction) {
  const weighing = await findInCompany(CoffeeWeighing, companyId, id, { lock: transaction.LOCK.UPDATE, transaction, notFoundMessage: 'Pesaje no encontrado' });
  if (weighing.payrollId) throw AppError.conflict('El pesaje ya está pagado: para corregirlo, anula primero la planilla');
  return weighing;
}

/** Corrige un pesaje sin pagar. Si cambia el día y no se escribe precio, toma el vigente ese día. */
async function updateWeighing(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const weighing = await unpaidWeighing(companyId, id, transaction);
    const values = {};
    if (data.pickerId !== undefined && data.pickerId !== weighing.pickerId) values.pickerId = (await activePicker(companyId, data.pickerId, transaction)).id;
    if (data.lotId !== undefined) values.lotId = (await lotFor(companyId, data.lotId, transaction))?.id ?? null;
    if (data.slot !== undefined) values.slot = data.slot;
    if (data.notes !== undefined) values.notes = blank(data.notes);
    if (data.weighDate !== undefined) {
      if (data.weighDate > (await today(companyId, transaction))) throw invalid('weighDate', 'La fecha no puede ser futura');
      values.weighDate = data.weighDate;
    }
    const kilos = data.kilos !== undefined ? positiveKilos(data.kilos) : weighing.kilos;
    let pricePerKg = weighing.pricePerKg;
    if (data.pricePerKg !== undefined && data.pricePerKg !== null && data.pricePerKg !== '') pricePerKg = await resolvePrice(companyId, null, data.pricePerKg, transaction);
    else if (values.weighDate && values.weighDate !== weighing.weighDate) pricePerKg = await resolvePrice(companyId, values.weighDate, null, transaction);
    Object.assign(values, { kilos, pricePerKg, amount: amountOf(kilos, pricePerKg) });

    const before = weighingSnapshot(weighing);
    await weighing.update(values, { transaction });
    const after = weighingSnapshot(weighing);
    const changed = WEIGHING_FIELDS.filter((f) => String(before[f] ?? '') !== String(after[f] ?? ''));
    if (changed.length) {
      await audit.record(
        {
          ...actor,
          action: 'coffee_weighing.updated',
          entityType: 'coffee_weighing',
          entityId: weighing.id,
          oldValues: Object.fromEntries(changed.map((f) => [f, before[f]])),
          newValues: Object.fromEntries(changed.map((f) => [f, after[f]])),
        },
        transaction
      );
    }
    return presentWeighing(weighing, transaction);
  });
}

async function removeWeighing(companyId, id, actor) {
  await sequelize.transaction(async (transaction) => {
    const weighing = await unpaidWeighing(companyId, id, transaction);
    await audit.record({ ...actor, action: 'coffee_weighing.deleted', entityType: 'coffee_weighing', entityId: weighing.id, oldValues: weighingSnapshot(weighing) }, transaction);
    await weighing.destroy({ transaction });
  });
}

/* ------------------------------ La semana ------------------------------- */

/**
 * Semana de lunes a domingo: por recolector, los kilos de cada día, el total,
 * lo que se le debe y lo pagado. `weekStart` puede ser cualquier día de la semana.
 */
async function week(companyId, filters = {}) {
  const currentDay = await today(companyId);
  const weekStart = weekStartOf(filters.weekStart ?? currentDay);
  const weekEnd = addDays(weekStart, 6);
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));

  const [weighings, payrolls, price, { baseCurrency }] = await Promise.all([
    CoffeeWeighing.findAll({
      where: tenantWhere(companyId, { weighDate: { [Op.between]: [weekStart, weekEnd] } }),
      include: [{ model: CoffeePicker, as: 'picker', attributes: ['id', 'name', 'isActive'] }],
      order: [['weighDate', 'ASC']],
    }),
    CoffeePayroll.findAll({
      where: tenantWhere(companyId, { kind: 'payroll', weekStart: { [Op.lte]: weekEnd }, weekEnd: { [Op.gte]: weekStart } }),
      include: [{ model: FinancialAccount, as: 'account', attributes: ['id', 'name'] }],
      order: [['payDate', 'ASC'], ['createdAt', 'ASC']],
    }),
    priceOn(companyId, currentDay),
    currencyService.getBaseCurrency(companyId),
  ]);

  const byPicker = new Map();
  for (const w of weighings) {
    let row = byPicker.get(w.pickerId);
    if (!row) {
      row = {
        picker: { id: w.picker.id, name: w.picker.name, isActive: w.picker.isActive },
        days: Object.fromEntries(days.map((d) => [d, '0.00'])),
        kilos: '0.00',
        amount: '0.00',
        paidAmount: '0.00',
        unpaidKilos: '0.00',
        unpaidAmount: '0.00',
        weighings: 0,
      };
      byPicker.set(w.pickerId, row);
    }
    row.days[w.weighDate] = addDecimal(row.days[w.weighDate], w.kilos);
    row.kilos = addDecimal(row.kilos, w.kilos);
    row.amount = addDecimal(row.amount, w.amount);
    row.weighings += 1;
    if (w.payrollId) row.paidAmount = addDecimal(row.paidAmount, w.amount);
    else {
      row.unpaidKilos = addDecimal(row.unpaidKilos, w.kilos);
      row.unpaidAmount = addDecimal(row.unpaidAmount, w.amount);
    }
  }
  const pickers = [...byPicker.values()].sort((a, b) => compareDecimal(b.kilos, a.kilos) || a.picker.name.localeCompare(b.picker.name, 'es'));
  const sum = (field) => pickers.reduce((acc, r) => addDecimal(acc, r[field]), '0.00');
  const dayTotals = Object.fromEntries(days.map((d) => [d, pickers.reduce((acc, r) => addDecimal(acc, r.days[d]), '0.00')]));

  return {
    weekStart,
    weekEnd,
    days,
    today: currentDay,
    baseCurrency,
    currentPrice: price,
    pickers,
    dayTotals,
    totals: { kilos: sum('kilos'), amount: sum('amount'), paidAmount: sum('paidAmount'), unpaidKilos: sum('unpaidKilos'), unpaidAmount: sum('unpaidAmount'), pickers: pickers.length },
    payrolls: payrolls.map((p) => ({ id: p.id, code: p.code, payDate: p.payDate, amount: p.amount, kilos: p.kilos, pickers: p.pickers, breakdown: p.breakdown, fundingSource: p.fundingSource, account: p.account ? { id: p.account.id, name: p.account.name } : null, fundingNote: p.fundingNote, status: p.status })),
  };
}

module.exports = {
  listPickers,
  getPicker,
  createPicker,
  updatePicker,
  removePicker,
  listPrices,
  priceOn,
  createPrice,
  removePrice,
  listWeighings,
  createWeighing,
  updateWeighing,
  removeWeighing,
  week,
};
