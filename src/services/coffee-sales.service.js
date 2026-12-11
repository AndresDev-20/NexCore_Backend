'use strict';

/**
 * Bodega y ventas de NexCoffe (Fase 35): café pergamino seco.
 *
 * Reglas:
 * - Entradas a bodega (SEC-0001): kilos de pergamino seco que salieron del
 *   beneficio y secado, con los kilos de cereza usados (opcional, para el
 *   rendimiento) y el lote (opcional). Se corrigen o borran mientras la bodega
 *   no quede en negativo.
 * - Existencias = entradas − ventas vigentes.
 * - Venta (VCF-0001): por kilo, arroba (12,5 kg) o carga (125 kg); el precio
 *   también por kilo, arroba o carga. Bruto = precio × cantidad en la unidad del
 *   precio, al centavo (BigInt). Descuentos del comprador (calidad, humedad…)
 *   ≤ bruto; neto = bruto − descuentos > 0. No se vende más de lo que hay.
 * - La plata entra a una cuenta de NexCore (activa, en moneda base; sube su
 *   saldo y el flujo de caja de Nexoon SIN ser ingreso ni cambiar su
 *   utilidad), en efectivo, a una cuenta personal u otro.
 * - No se edita lo que mueve plata o café: se ANULA (con motivo) y el
 *   compensatorio va con la fecha de hoy; el café vuelve a la bodega. Lo
 *   descriptivo (comprador, notas) sí se corrige.
 */
const { Op, UniqueConstraintError } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, CoffeeDryBatch, CoffeeLot, CoffeeSale, FinancialAccount, User } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { addDecimal, subtractDecimal, compareDecimal, multiplyDecimal, divideDecimal, normalizeDecimal } = require('../utils/decimal');
const sequenceService = require('./sequence.service');
const audit = require('./audit.service');
const currencyService = require('./currency.service');
const { today, invalid } = require('./finance-document.helpers');
const { baseAccount } = require('./coffee-money.helpers');
const { KILOS_PER_UNIT, SALE_SEQUENCE, SALE_PREFIX, DRY_BATCH_SEQUENCE, DRY_BATCH_PREFIX } = require('../constants/coffee');

const money = (v) => normalizeDecimal(v ?? '0', 2);
const kilos3 = (v) => normalizeDecimal(v ?? '0', 3);
const blank = (v) => (v === undefined ? undefined : v === null || String(v).trim() === '' ? null : String(v).trim());
const person = (u) => (u ? { id: u.id, fullName: u.fullName } : null);

/** Kilos → arrobas (2 decimales) para los textos. */
const arrobasOf = (kilos) => divideDecimal(kilos3(kilos), KILOS_PER_UNIT.arroba, { aScale: 3, bScale: 3, resultScale: 2 });

/* ------------------------------- Existencias ------------------------------ */

/** Kilos en bodega (3 decimales). */
async function stockKilos(companyId, transaction) {
  const [produced, sold] = await Promise.all([
    CoffeeDryBatch.sum('kilos', { where: { companyId }, transaction }),
    CoffeeSale.sum('kilos', { where: { companyId, kind: 'sale', status: 'confirmed' }, transaction }),
  ]);
  return subtractDecimal(kilos3(produced), kilos3(sold), 3);
}

async function stock(companyId) {
  const [produced, sold, cherry] = await Promise.all([
    CoffeeDryBatch.sum('kilos', { where: { companyId } }),
    CoffeeSale.sum('kilos', { where: { companyId, kind: 'sale', status: 'confirmed' } }),
    CoffeeDryBatch.findOne({
      where: { companyId, cherryKilos: { [Op.ne]: null } },
      attributes: [
        [sequelize.fn('SUM', sequelize.col('cherry_kilos')), 'cherry'],
        [sequelize.fn('SUM', sequelize.col('kilos')), 'dry'],
      ],
      raw: true,
    }),
  ]);
  const kilos = subtractDecimal(kilos3(produced), kilos3(sold), 3);
  // Rendimiento: kilos de cereza por kilo seco, solo con las entradas que traen la cereza.
  const yieldRatio = cherry?.dry && compareDecimal(cherry.dry, '0') > 0 ? divideDecimal(money(cherry.cherry), money(cherry.dry), { aScale: 2, bScale: 2, resultScale: 2 }) : null;
  return { producedKilos: kilos3(produced), soldKilos: kilos3(sold), kilos, arrobas: arrobasOf(kilos), cargas: divideDecimal(kilos, KILOS_PER_UNIT.carga, { aScale: 3, bScale: 3, resultScale: 2 }), cherryPerDryKilo: yieldRatio };
}

function stockError(field, available, needed) {
  return invalid(field, `En bodega hay ${available} kg (${arrobasOf(available)} @) y esto necesita ${needed} kg`);
}

/* ---------------------------- Entradas a bodega --------------------------- */

const batchIncludes = [
  { model: CoffeeLot, as: 'lot', attributes: ['id', 'code', 'name'] },
  { model: User, as: 'createdBy', attributes: ['id', 'fullName'], paranoid: false },
];
const serializeBatch = (b) => ({
  id: b.id,
  code: b.code,
  producedOn: b.producedOn,
  kilos: b.kilos,
  arrobas: arrobasOf(b.kilos),
  cherryKilos: b.cherryKilos,
  cherryPerDryKilo: b.cherryKilos ? divideDecimal(b.cherryKilos, b.kilos, { aScale: 2, bScale: 2, resultScale: 2 }) : null,
  lot: b.lot ? { id: b.lot.id, code: b.lot.code, name: b.lot.name } : null,
  notes: b.notes,
  createdBy: person(b.createdBy),
  createdAt: b.createdAt,
});
const BATCH_FIELDS = ['code', 'producedOn', 'kilos', 'cherryKilos', 'lotId', 'notes'];
const batchSnapshot = (b) => Object.fromEntries(BATCH_FIELDS.map((f) => [f, b[f] ?? null]));

async function listBatches(companyId, filters = {}) {
  const where = tenantWhere(companyId);
  if (filters.dateFrom || filters.dateTo) {
    where.producedOn = { ...(filters.dateFrom ? { [Op.gte]: filters.dateFrom } : {}), ...(filters.dateTo ? { [Op.lte]: filters.dateTo } : {}) };
  }
  if (filters.lotId) where.lotId = filters.lotId;
  const rows = await CoffeeDryBatch.findAll({ where, include: batchIncludes, order: [['producedOn', 'DESC'], ['createdAt', 'DESC']], limit: 1000 });
  return rows.map(serializeBatch);
}

async function lotFor(companyId, lotId, transaction) {
  if (!lotId) return null;
  const lot = await CoffeeLot.findOne({ where: tenantWhere(companyId, { id: lotId }), transaction });
  if (!lot) throw invalid('lotId', 'El lote no existe');
  return lot;
}

function positive(field, value) {
  const v = money(value);
  if (compareDecimal(v, '0') <= 0) throw invalid(field, 'Debe ser mayor que cero');
  return v;
}

async function batchValues(companyId, data, transaction) {
  const values = {};
  if (data.producedOn !== undefined) {
    if (data.producedOn > (await today(companyId, transaction))) throw invalid('producedOn', 'La fecha no puede ser futura');
    values.producedOn = data.producedOn;
  }
  if (data.kilos !== undefined) values.kilos = positive('kilos', data.kilos);
  if (data.cherryKilos !== undefined) values.cherryKilos = data.cherryKilos === null || data.cherryKilos === '' ? null : positive('cherryKilos', data.cherryKilos);
  if (data.lotId !== undefined) values.lotId = (await lotFor(companyId, data.lotId, transaction))?.id ?? null;
  if (data.notes !== undefined) values.notes = blank(data.notes);
  return values;
}

/** Serializa los cambios de bodega de la empresa (evita dos ventas a la vez sobre el mismo café). */
async function lockStock(companyId, transaction) {
  await sequelize.query('SELECT id FROM companies WHERE id = :companyId FOR UPDATE', { replacements: { companyId }, transaction });
}

async function presentBatch(batch, transaction) {
  await batch.reload({ include: batchIncludes, transaction });
  return serializeBatch(batch);
}

/** data: { producedOn?, kilos, cherryKilos?, lotId?, notes? } */
async function createBatch(companyId, data, actor) {
  try {
    return await sequelize.transaction(async (transaction) => {
      const values = await batchValues(companyId, data, transaction);
      const code = await sequenceService.nextCode(companyId, DRY_BATCH_SEQUENCE, DRY_BATCH_PREFIX, transaction);
      const batch = await CoffeeDryBatch.create(
        { companyId, code, producedOn: values.producedOn ?? (await today(companyId, transaction)), cherryKilos: null, lotId: null, notes: null, ...values, createdByUserId: actor.userId ?? null },
        { transaction }
      );
      await audit.record({ ...actor, action: 'coffee_dry_batch.created', entityType: 'coffee_dry_batch', entityId: batch.id, newValues: batchSnapshot(batch) }, transaction);
      return presentBatch(batch, transaction);
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw AppError.conflict('El consecutivo de la entrada ya existe: inténtalo de nuevo');
    throw error;
  }
}

async function updateBatch(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    await lockStock(companyId, transaction);
    const batch = await findInCompany(CoffeeDryBatch, companyId, id, { lock: transaction.LOCK.UPDATE, transaction, notFoundMessage: 'Entrada no encontrada' });
    const values = await batchValues(companyId, data, transaction);
    if (values.kilos && compareDecimal(values.kilos, batch.kilos) < 0) {
      const available = await stockKilos(companyId, transaction);
      const less = subtractDecimal(batch.kilos, values.kilos);
      if (compareDecimal(available, less, 3) < 0) throw stockError('kilos', available, less);
    }
    const before = batchSnapshot(batch);
    await batch.update(values, { transaction });
    const after = batchSnapshot(batch);
    const changed = BATCH_FIELDS.filter((f) => String(before[f] ?? '') !== String(after[f] ?? ''));
    if (changed.length) {
      await audit.record(
        {
          ...actor,
          action: 'coffee_dry_batch.updated',
          entityType: 'coffee_dry_batch',
          entityId: batch.id,
          oldValues: Object.fromEntries(changed.map((f) => [f, before[f]])),
          newValues: Object.fromEntries(changed.map((f) => [f, after[f]])),
        },
        transaction
      );
    }
    return presentBatch(batch, transaction);
  });
}

async function removeBatch(companyId, id, actor) {
  await sequelize.transaction(async (transaction) => {
    await lockStock(companyId, transaction);
    const batch = await findInCompany(CoffeeDryBatch, companyId, id, { lock: transaction.LOCK.UPDATE, transaction, notFoundMessage: 'Entrada no encontrada' });
    const available = await stockKilos(companyId, transaction);
    if (compareDecimal(available, batch.kilos, 3) < 0) {
      throw AppError.conflict(`Ese café ya se vendió: en bodega quedan ${available} kg y la entrada tiene ${batch.kilos} kg`);
    }
    await audit.record({ ...actor, action: 'coffee_dry_batch.deleted', entityType: 'coffee_dry_batch', entityId: batch.id, oldValues: batchSnapshot(batch) }, transaction);
    await batch.destroy({ transaction });
  });
}

/* --------------------------------- Ventas --------------------------------- */

const saleIncludes = [
  { model: FinancialAccount, as: 'account', attributes: ['id', 'name', 'type', 'currencyCode'] },
  { model: CoffeeSale, as: 'reverses', attributes: ['id', 'code', 'saleDate'] },
  { model: CoffeeSale, as: 'reversal', attributes: ['id', 'saleDate'] },
  { model: User, as: 'createdBy', attributes: ['id', 'fullName'], paranoid: false },
  { model: User, as: 'voidedBy', attributes: ['id', 'fullName'], paranoid: false },
];

function serializeSale(s) {
  return {
    id: s.id,
    code: s.code ?? s.reverses?.code ?? null,
    kind: s.kind,
    status: s.status,
    saleDate: s.saleDate,
    buyer: s.buyer,
    quantity: s.quantity,
    quantityUnit: s.quantityUnit,
    kilos: s.kilos,
    arrobas: arrobasOf(s.kilos),
    priceUnit: s.priceUnit,
    unitPrice: s.unitPrice,
    pricePerArroba: multiplyDecimal(divideDecimal(s.unitPrice, KILOS_PER_UNIT[s.priceUnit], { aScale: 2, bScale: 3, resultScale: 6 }), KILOS_PER_UNIT.arroba, { aScale: 6, bScale: 3, resultScale: 2 }),
    grossAmount: s.grossAmount,
    deductions: s.deductions,
    deductionNote: s.deductionNote,
    destination: s.destination,
    account: s.account ? { id: s.account.id, name: s.account.name, type: s.account.type, currencyCode: s.account.currencyCode } : null,
    destinationNote: s.destinationNote,
    currencyCode: s.currencyCode,
    amount: s.amount,
    amountBase: s.amountBase,
    notes: s.notes,
    reverses: s.reverses ? { id: s.reverses.id, code: s.reverses.code, saleDate: s.reverses.saleDate } : null,
    reversal: s.reversal ? { id: s.reversal.id, saleDate: s.reversal.saleDate } : null,
    createdBy: person(s.createdBy),
    voidedBy: person(s.voidedBy),
    voidedAt: s.voidedAt,
    voidReason: s.voidReason,
    createdAt: s.createdAt,
  };
}

const SALE_FIELDS = ['code', 'saleDate', 'buyer', 'quantity', 'quantityUnit', 'kilos', 'priceUnit', 'unitPrice', 'grossAmount', 'deductions', 'deductionNote', 'destination', 'financialAccountId', 'destinationNote', 'currencyCode', 'amount', 'notes', 'status'];
const saleSnapshot = (s) => Object.fromEntries(SALE_FIELDS.map((f) => [f, s[f] ?? null]));

async function presentSale(sale, transaction) {
  await sale.reload({ include: saleIncludes, transaction });
  return serializeSale(sale);
}

/** Filtros: dateFrom/dateTo, status, destination, accountId, search (comprador o código), includeReversals. */
async function listSales(companyId, filters = {}) {
  const { page, limit, offset } = getPagination(filters);
  const where = tenantWhere(companyId, { kind: filters.includeReversals ? ['sale', 'reversal'] : 'sale' });
  if (filters.status) where.status = filters.status;
  if (filters.destination) where.destination = filters.destination;
  if (filters.accountId) where.financialAccountId = filters.accountId;
  if (filters.dateFrom || filters.dateTo) {
    where.saleDate = { ...(filters.dateFrom ? { [Op.gte]: filters.dateFrom } : {}), ...(filters.dateTo ? { [Op.lte]: filters.dateTo } : {}) };
  }
  if (filters.search) {
    const like = `%${String(filters.search).replace(/[%_\\]/g, '\\$&')}%`;
    where[Op.or] = [{ buyer: { [Op.like]: like } }, { code: { [Op.like]: like } }, { notes: { [Op.like]: like } }];
  }
  const [{ rows, count }, vigentes] = await Promise.all([
    CoffeeSale.findAndCountAll({ where, include: saleIncludes, order: [['saleDate', 'DESC'], ['createdAt', 'DESC']], limit, offset, distinct: true }),
    CoffeeSale.findAll({ where: { ...where, kind: 'sale', status: 'confirmed' }, attributes: ['amountBase', 'kilos', 'grossAmount', 'deductions'], raw: true }),
  ]);
  const totals = vigentes.reduce(
    (acc, r) => ({
      count: acc.count + 1,
      amountBase: addDecimal(acc.amountBase, r.amountBase),
      grossAmount: addDecimal(acc.grossAmount, r.grossAmount),
      deductions: addDecimal(acc.deductions, r.deductions),
      kilos: addDecimal(acc.kilos, r.kilos, 3),
    }),
    { count: 0, amountBase: '0.00', grossAmount: '0.00', deductions: '0.00', kilos: '0.000' }
  );
  totals.arrobas = arrobasOf(totals.kilos);
  return { rows: rows.map(serializeSale), meta: { ...buildPaginationMeta({ total: count, page, limit }), totals } };
}

async function getSale(companyId, id) {
  return serializeSale(await findInCompany(CoffeeSale, companyId, id, { include: saleIncludes, notFoundMessage: 'Venta no encontrada' }));
}

/** Kilos de la cantidad, y bruto = precio × cantidad en la unidad del precio. */
function priceSale({ quantity, quantityUnit, priceUnit, unitPrice }) {
  const kilos = multiplyDecimal(quantity, KILOS_PER_UNIT[quantityUnit], { aScale: 2, bScale: 3, resultScale: 3 });
  const inPriceUnits = divideDecimal(kilos, KILOS_PER_UNIT[priceUnit], { aScale: 3, bScale: 3, resultScale: 6 });
  const grossAmount = multiplyDecimal(unitPrice, inPriceUnits, { aScale: 2, bScale: 6, resultScale: 2 });
  return { kilos, grossAmount };
}

/**
 * data: { saleDate?, buyer, quantity, quantityUnit, priceUnit?, unitPrice, deductions?, deductionNote?,
 *         destination, financialAccountId?, destinationNote?, notes? }
 */
async function createSale(companyId, data, actor) {
  try {
    return await sequelize.transaction(async (transaction) => {
      await lockStock(companyId, transaction);
      const currentDay = await today(companyId, transaction);
      const saleDate = data.saleDate ?? currentDay;
      if (saleDate > currentDay) throw invalid('saleDate', 'La fecha no puede ser futura');

      const quantity = positive('quantity', data.quantity);
      const unitPrice = positive('unitPrice', data.unitPrice);
      const priceUnit = data.priceUnit ?? data.quantityUnit;
      const { kilos, grossAmount } = priceSale({ quantity, quantityUnit: data.quantityUnit, priceUnit, unitPrice });
      if (compareDecimal(grossAmount, '0') <= 0) throw invalid('unitPrice', 'El valor de la venta da cero: revisa la cantidad y el precio');
      const deductions = money(data.deductions ?? '0');
      if (compareDecimal(deductions, '0') < 0) throw invalid('deductions', 'Los descuentos no pueden ser negativos');
      if (compareDecimal(deductions, grossAmount) >= 0) throw invalid('deductions', `Los descuentos deben ser menores que el valor de la venta (${grossAmount})`);
      const amount = subtractDecimal(grossAmount, deductions);

      const available = await stockKilos(companyId, transaction);
      if (compareDecimal(available, kilos, 3) < 0) throw stockError('quantity', available, kilos);

      let account = null;
      let currencyCode;
      if (data.destination === 'account') {
        ({ account, baseCurrency: currencyCode } = await baseAccount(companyId, data.financialAccountId, saleDate, transaction, { what: 'la venta' }));
      } else {
        if (data.financialAccountId) throw invalid('financialAccountId', 'Solo se elige cuenta cuando la plata entra a una cuenta de NexCore');
        ({ baseCurrency: currencyCode } = await currencyService.getBaseCurrency(companyId, transaction));
      }

      const code = await sequenceService.nextCode(companyId, SALE_SEQUENCE, SALE_PREFIX, transaction);
      const sale = await CoffeeSale.create(
        {
          companyId,
          code,
          kind: 'sale',
          saleDate,
          buyer: String(data.buyer).trim(),
          quantity,
          quantityUnit: data.quantityUnit,
          kilos,
          priceUnit,
          unitPrice,
          grossAmount,
          deductions,
          deductionNote: blank(data.deductionNote) ?? null,
          destination: data.destination,
          financialAccountId: account?.id ?? null,
          destinationNote: blank(data.destinationNote) ?? null,
          currencyCode,
          amount,
          amountBase: amount,
          notes: blank(data.notes) ?? null,
          status: 'confirmed',
          createdByUserId: actor.userId ?? null,
        },
        { transaction }
      );
      await audit.record({ ...actor, action: 'coffee_sale.created', entityType: 'coffee_sale', entityId: sale.id, newValues: saleSnapshot(sale) }, transaction);
      return presentSale(sale, transaction);
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw AppError.conflict('El consecutivo de la venta ya existe: inténtalo de nuevo');
    throw error;
  }
}

const SALE_EDITABLE = ['buyer', 'deductionNote', 'destinationNote', 'notes'];

async function updateSale(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const sale = await findInCompany(CoffeeSale, companyId, id, { lock: transaction.LOCK.UPDATE, transaction, notFoundMessage: 'Venta no encontrada' });
    if (sale.kind === 'reversal') throw AppError.conflict('Un movimiento compensatorio no se edita');
    if (sale.status === 'void') throw AppError.conflict('La venta está anulada');
    const values = {};
    if (data.buyer !== undefined) values.buyer = String(data.buyer).trim();
    for (const field of ['deductionNote', 'destinationNote', 'notes']) if (data[field] !== undefined) values[field] = blank(data[field]);
    const before = saleSnapshot(sale);
    await sale.update(values, { transaction });
    const after = saleSnapshot(sale);
    const changed = SALE_EDITABLE.filter((f) => String(before[f] ?? '') !== String(after[f] ?? ''));
    if (changed.length) {
      await audit.record(
        {
          ...actor,
          action: 'coffee_sale.updated',
          entityType: 'coffee_sale',
          entityId: sale.id,
          oldValues: Object.fromEntries(changed.map((f) => [f, before[f]])),
          newValues: Object.fromEntries(changed.map((f) => [f, after[f]])),
        },
        transaction
      );
    }
    return presentSale(sale, transaction);
  });
}

/** data: { reason }. Compensatorio con la fecha de hoy; el café vuelve a la bodega. */
async function voidSale(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const sale = await findInCompany(CoffeeSale, companyId, id, { lock: transaction.LOCK.UPDATE, transaction, notFoundMessage: 'Venta no encontrada' });
    if (sale.kind === 'reversal') throw AppError.conflict('Un movimiento compensatorio no se anula');
    if (sale.status === 'void') throw AppError.conflict('La venta ya está anulada');
    const voidDate = await today(companyId, transaction);
    await sale.update({ status: 'void', voidReason: data.reason, voidedAt: new Date(), voidedByUserId: actor.userId ?? null }, { transaction });
    const reversal = await CoffeeSale.create(
      {
        companyId,
        kind: 'reversal',
        reversesSaleId: sale.id,
        saleDate: voidDate,
        buyer: sale.buyer,
        quantity: sale.quantity,
        quantityUnit: sale.quantityUnit,
        kilos: sale.kilos,
        priceUnit: sale.priceUnit,
        unitPrice: sale.unitPrice,
        grossAmount: sale.grossAmount,
        deductions: sale.deductions,
        destination: sale.destination,
        financialAccountId: sale.financialAccountId,
        destinationNote: sale.destinationNote,
        currencyCode: sale.currencyCode,
        amount: sale.amount,
        amountBase: sale.amountBase,
        notes: `Anulación de ${sale.code}: ${data.reason}`.slice(0, 1000),
        status: 'confirmed',
        createdByUserId: actor.userId ?? null,
      },
      { transaction }
    );
    await audit.record(
      {
        ...actor,
        action: 'coffee_sale.voided',
        entityType: 'coffee_sale',
        entityId: sale.id,
        oldValues: { status: 'confirmed' },
        newValues: { status: 'void', voidReason: data.reason, reversalId: reversal.id, reversalDate: voidDate },
      },
      transaction
    );
    return presentSale(sale, transaction);
  });
}

module.exports = {
  stock,
  listBatches,
  createBatch,
  updateBatch,
  removeBatch,
  listSales,
  getSale,
  createSale,
  updateSale,
  voidSale,
  priceSale,
};
