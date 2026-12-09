'use strict';

/**
 * Lotes de NexCoffe (Fase 34).
 *
 * Reglas:
 * - Código LOT-0001 por empresa; nombre único en la empresa.
 * - La fecha de siembra no puede ser futura (puede ser de hace meses: el
 *   cultivo existía antes de NexCore). La edad, la etapa y la fecha de la
 *   primera cosecha se calculan con los meses a cosecha del lote (24 por
 *   defecto, entre 6 y 60).
 * - Se elimina solo si no tiene inversiones ni plan de labores; si ya tiene,
 *   se marca «retirado» (lo invertido se conserva).
 * - Todo cambio queda en auditoría, en la misma transacción.
 */
const { Op, UniqueConstraintError } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, CoffeeLot, CoffeeInvestment, CoffeeCarePlan } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { normalizeDecimal } = require('../utils/decimal');
const sequenceService = require('./sequence.service');
const audit = require('./audit.service');
const { today, invalid } = require('./finance-document.helpers');
const { lotAge, investedByLot, figuresByLot } = require('./coffee-figures.service');
const { LOT_SEQUENCE, LOT_PREFIX, DEFAULT_FIRST_HARVEST_MONTHS } = require('../constants/coffee');

const NOT_FOUND = 'Lote no encontrado';
const FIELDS = ['code', 'name', 'location', 'areaHectares', 'variety', 'trees', 'plantedOn', 'firstHarvestMonths', 'status', 'notes'];
const snapshot = (lot) => Object.fromEntries(FIELDS.map((f) => [f, lot[f] ?? null]));

function serialize(lot, currentDay, figures) {
  return {
    id: lot.id,
    code: lot.code,
    name: lot.name,
    location: lot.location,
    areaHectares: lot.areaHectares,
    variety: lot.variety,
    trees: lot.trees,
    plantedOn: lot.plantedOn,
    firstHarvestMonths: lot.firstHarvestMonths,
    status: lot.status,
    notes: lot.notes,
    age: lotAge(lot, currentDay),
    invested: figures ?? { count: 0, direct: '0.00', farmShare: '0.00', total: '0.00', perTree: '0.00' },
    createdAt: lot.createdAt,
    updatedAt: lot.updatedAt,
  };
}

const duplicate = () => AppError.conflict('Ya existe un lote con ese nombre', [{ field: 'name', message: 'Nombre en uso' }]);

/** Todos los lotes con su edad y lo invertido (la parte de la finca se reparte entre todos los no retirados). */
async function withFigures(companyId, lots) {
  const [currentDay, all, invested] = await Promise.all([
    today(companyId),
    CoffeeLot.findAll({ where: tenantWhere(companyId), attributes: ['id', 'trees', 'status'] }),
    investedByLot(companyId),
  ]);
  const figures = figuresByLot(all, invested);
  return lots.map((lot) => serialize(lot, currentDay, figures.get(lot.id)));
}

/** Filtros: status, search. Por defecto, los no retirados. */
async function list(companyId, filters = {}) {
  const where = tenantWhere(companyId);
  if (filters.status) where.status = filters.status;
  else if (!filters.includeRetired) where.status = { [Op.ne]: 'retired' };
  if (filters.search) {
    const like = `%${String(filters.search).replace(/[%_\\]/g, '\\$&')}%`;
    where[Op.or] = [{ name: { [Op.like]: like } }, { code: { [Op.like]: like } }, { variety: { [Op.like]: like } }, { location: { [Op.like]: like } }];
  }
  const lots = await CoffeeLot.findAll({ where, order: [['plantedOn', 'ASC'], ['name', 'ASC']] });
  return withFigures(companyId, lots);
}

async function getById(companyId, id) {
  const lot = await findInCompany(CoffeeLot, companyId, id, { notFoundMessage: NOT_FOUND });
  return (await withFigures(companyId, [lot]))[0];
}

async function assertPlantedOn(companyId, date, transaction) {
  if (date > (await today(companyId, transaction))) throw invalid('plantedOn', 'La fecha de siembra no puede ser futura');
}

const valuesOf = (data) => {
  const values = {};
  for (const field of ['name', 'variety', 'trees', 'plantedOn', 'firstHarvestMonths', 'status']) {
    if (data[field] !== undefined) values[field] = data[field];
  }
  for (const field of ['location', 'notes']) {
    if (data[field] !== undefined) values[field] = data[field] || null;
  }
  if (data.areaHectares !== undefined) values.areaHectares = data.areaHectares === null || data.areaHectares === '' ? null : normalizeDecimal(data.areaHectares, 4);
  return values;
};

/** data: { name, variety, trees, plantedOn, location?, areaHectares?, firstHarvestMonths?, notes? } */
async function create(companyId, data, actor) {
  try {
    const lot = await sequelize.transaction(async (transaction) => {
      await assertPlantedOn(companyId, data.plantedOn, transaction);
      const code = await sequenceService.nextCode(companyId, LOT_SEQUENCE, LOT_PREFIX, transaction);
      const created = await CoffeeLot.create(
        {
          firstHarvestMonths: DEFAULT_FIRST_HARVEST_MONTHS,
          location: null,
          areaHectares: null,
          notes: null,
          ...valuesOf(data),
          companyId,
          code,
          status: 'active',
          createdByUserId: actor.userId ?? null,
        },
        { transaction }
      );
      await audit.record({ ...actor, action: 'coffee_lot.created', entityType: 'coffee_lot', entityId: created.id, newValues: snapshot(created) }, transaction);
      return created;
    });
    return getById(companyId, lot.id);
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw duplicate();
    throw error;
  }
}

async function update(companyId, id, data, actor) {
  try {
    await sequelize.transaction(async (transaction) => {
      const lot = await findInCompany(CoffeeLot, companyId, id, { lock: transaction.LOCK.UPDATE, transaction, notFoundMessage: NOT_FOUND });
      const values = valuesOf(data);
      if (values.plantedOn) await assertPlantedOn(companyId, values.plantedOn, transaction);
      const before = snapshot(lot);
      await lot.update(values, { transaction });
      const after = snapshot(lot);
      const changed = FIELDS.filter((f) => String(before[f] ?? '') !== String(after[f] ?? ''));
      if (changed.length) {
        await audit.record(
          {
            ...actor,
            action: 'coffee_lot.updated',
            entityType: 'coffee_lot',
            entityId: lot.id,
            oldValues: Object.fromEntries(changed.map((f) => [f, before[f]])),
            newValues: Object.fromEntries(changed.map((f) => [f, after[f]])),
          },
          transaction
        );
      }
    });
    return getById(companyId, id);
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw duplicate();
    throw error;
  }
}

/** Solo sin inversiones ni plan de labores (si ya tiene, se marca retirado). */
async function remove(companyId, id, actor) {
  return sequelize.transaction(async (transaction) => {
    const lot = await findInCompany(CoffeeLot, companyId, id, { lock: transaction.LOCK.UPDATE, transaction, notFoundMessage: NOT_FOUND });
    const [investments, plans] = await Promise.all([
      CoffeeInvestment.count({ where: { companyId, lotId: lot.id }, transaction }),
      CoffeeCarePlan.count({ where: { companyId, lotId: lot.id }, transaction }),
    ]);
    if (investments || plans) {
      throw AppError.conflict('El lote ya tiene inversiones o labores registradas: márcalo como retirado para conservar su historia');
    }
    await audit.record({ ...actor, action: 'coffee_lot.deleted', entityType: 'coffee_lot', entityId: lot.id, oldValues: snapshot(lot) }, transaction);
    await lot.destroy({ transaction });
    return { id: lot.id };
  });
}

module.exports = { list, getById, create, update, remove };
