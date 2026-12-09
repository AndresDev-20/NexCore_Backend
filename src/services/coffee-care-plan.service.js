'use strict';

/**
 * Plan de labores de NexCoffe (Fase 34): cada cuántas semanas o meses toca
 * cada labor (abono cada 4 meses, limpia cada 3…), para un lote o para toda
 * la finca.
 *
 * La PRÓXIMA fecha se calcula con la última inversión vigente de esa labor:
 * - plan de un lote: las de ese lote y las de toda la finca;
 * - plan de toda la finca: las de cualquier lote o de toda la finca.
 * Si todavía no hay ninguna, la próxima es la fecha de inicio del plan.
 * Estado: vencida (ya pasó), pronto (dentro de 15 días) o al día.
 *
 * Un solo plan activo por lote (o finca) y labor. No mueve dinero: se puede
 * eliminar (queda en auditoría).
 */
const { QueryTypes } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, CoffeeCarePlan, CoffeeLot } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { addDays, addMonths, daysBetween } = require('../utils/dates');
const audit = require('./audit.service');
const { today, invalid } = require('./finance-document.helpers');
const { DUE_SOON_DAYS, MAX_INTERVAL } = require('../constants/coffee');

const NOT_FOUND = 'Labor del plan no encontrada';
const FIELDS = ['lotId', 'activityType', 'intervalValue', 'intervalUnit', 'startOn', 'notes', 'isActive'];
const snapshot = (p) => Object.fromEntries(FIELDS.map((f) => [f, p[f] ?? null]));

const nextAfter = (date, plan) => (plan.intervalUnit === 'week' ? addDays(date, plan.intervalValue * 7) : addMonths(date, plan.intervalValue));

/** Última fecha (vigente) de cada labor por lote: Map 'lotId|type' → fecha ('farm' para toda la finca). */
async function lastDoneMap(companyId) {
  const rows = await sequelize.query(
    `SELECT lot_id AS lotId, activity_type AS activityType, MAX(investment_date) AS lastDate
       FROM coffee_investments
      WHERE company_id = :companyId AND kind = 'investment' AND status = 'confirmed'
      GROUP BY lot_id, activity_type`,
    { replacements: { companyId }, type: QueryTypes.SELECT }
  );
  const map = new Map();
  for (const r of rows) map.set(`${r.lotId ?? 'farm'}|${r.activityType}`, String(r.lastDate).slice(0, 10));
  return map;
}

function lastDoneFor(plan, map) {
  const max = (...dates) => dates.filter(Boolean).sort().pop() ?? null;
  if (plan.lotId) return max(map.get(`${plan.lotId}|${plan.activityType}`), map.get(`farm|${plan.activityType}`));
  return max(...[...map].filter(([key]) => key.endsWith(`|${plan.activityType}`)).map(([, date]) => date));
}

function schedule(plan, map, currentDay) {
  const lastDone = lastDoneFor(plan, map);
  const nextDue = lastDone ? nextAfter(lastDone, plan) : plan.startOn;
  const daysLeft = daysBetween(currentDay, nextDue);
  let dueStatus = 'ok';
  if (daysLeft < 0) dueStatus = 'overdue';
  else if (daysLeft <= DUE_SOON_DAYS) dueStatus = 'soon';
  return { lastDone, nextDue, daysLeft, dueStatus };
}

function serialize(plan, map, currentDay) {
  return {
    id: plan.id,
    lot: plan.lot ? { id: plan.lot.id, code: plan.lot.code, name: plan.lot.name, status: plan.lot.status } : null,
    activityType: plan.activityType,
    intervalValue: plan.intervalValue,
    intervalUnit: plan.intervalUnit,
    startOn: plan.startOn,
    notes: plan.notes,
    isActive: plan.isActive,
    ...(plan.isActive ? schedule(plan, map, currentDay) : { lastDone: lastDoneFor(plan, map), nextDue: null, daysLeft: null, dueStatus: 'inactive' }),
    createdAt: plan.createdAt,
  };
}

const include = [{ model: CoffeeLot, as: 'lot', attributes: ['id', 'code', 'name', 'status'] }];
const ORDER = { overdue: 0, soon: 1, ok: 2, inactive: 3 };

/** Filtros: lotId (o 'farm'), includeInactive. Ordenado por lo más urgente. */
async function list(companyId, filters = {}) {
  const where = tenantWhere(companyId);
  if (filters.lotId === 'farm') where.lotId = null;
  else if (filters.lotId) where.lotId = filters.lotId;
  if (!filters.includeInactive) where.isActive = true;
  const [plans, map, currentDay] = await Promise.all([CoffeeCarePlan.findAll({ where, include }), lastDoneMap(companyId), today(companyId)]);
  return plans
    .map((p) => serialize(p, map, currentDay))
    // Los planes de lotes retirados no avisan.
    .filter((p) => filters.includeInactive || p.lot?.status !== 'retired')
    .sort((a, b) => ORDER[a.dueStatus] - ORDER[b.dueStatus] || String(a.nextDue).localeCompare(String(b.nextDue)));
}

async function getById(companyId, id) {
  const plan = await findInCompany(CoffeeCarePlan, companyId, id, { include, notFoundMessage: NOT_FOUND });
  const [map, currentDay] = await Promise.all([lastDoneMap(companyId), today(companyId)]);
  return serialize(plan, map, currentDay);
}

function assertInterval(value, unit) {
  if (value > MAX_INTERVAL[unit]) throw invalid('intervalValue', `Máximo ${MAX_INTERVAL[unit]} ${unit === 'week' ? 'semanas' : 'meses'}`);
}

async function assertUnique(companyId, { lotId, activityType, exceptId }, transaction) {
  const where = tenantWhere(companyId, { lotId: lotId ?? null, activityType, isActive: true });
  const existing = await CoffeeCarePlan.findOne({ where, transaction });
  if (existing && existing.id !== exceptId) {
    throw AppError.conflict(`Ya hay un plan activo de esa labor para ${lotId ? 'ese lote' : 'toda la finca'}: edítalo`, [{ field: 'activityType', message: 'Labor ya planeada' }]);
  }
}

async function findLot(companyId, lotId, transaction) {
  if (!lotId) return null;
  const lot = await CoffeeLot.findOne({ where: tenantWhere(companyId, { id: lotId }), transaction });
  if (!lot) throw invalid('lotId', 'El lote no existe');
  return lot;
}

/** data: { lotId?, activityType, intervalValue, intervalUnit, startOn?, notes? } */
async function create(companyId, data, actor) {
  const plan = await sequelize.transaction(async (transaction) => {
    const lot = await findLot(companyId, data.lotId, transaction);
    if (lot?.status === 'retired') throw invalid('lotId', `El lote ${lot.name} está retirado`);
    assertInterval(data.intervalValue, data.intervalUnit);
    await assertUnique(companyId, { lotId: lot?.id, activityType: data.activityType }, transaction);
    const created = await CoffeeCarePlan.create(
      {
        companyId,
        lotId: lot?.id ?? null,
        activityType: data.activityType,
        intervalValue: data.intervalValue,
        intervalUnit: data.intervalUnit,
        startOn: data.startOn ?? (await today(companyId, transaction)),
        notes: data.notes || null,
        isActive: true,
        createdByUserId: actor.userId ?? null,
      },
      { transaction }
    );
    await audit.record({ ...actor, action: 'coffee_care_plan.created', entityType: 'coffee_care_plan', entityId: created.id, newValues: snapshot(created) }, transaction);
    return created;
  });
  return getById(companyId, plan.id);
}

async function update(companyId, id, data, actor) {
  await sequelize.transaction(async (transaction) => {
    const plan = await findInCompany(CoffeeCarePlan, companyId, id, { lock: transaction.LOCK.UPDATE, transaction, notFoundMessage: NOT_FOUND });
    const values = {};
    if (data.lotId !== undefined) values.lotId = (await findLot(companyId, data.lotId, transaction))?.id ?? null;
    for (const field of ['activityType', 'intervalValue', 'intervalUnit', 'startOn', 'isActive']) if (data[field] !== undefined) values[field] = data[field];
    if (data.notes !== undefined) values.notes = data.notes || null;
    const next = { ...snapshot(plan), ...values };
    assertInterval(next.intervalValue, next.intervalUnit);
    if (next.isActive) await assertUnique(companyId, { lotId: next.lotId, activityType: next.activityType, exceptId: plan.id }, transaction);

    const before = snapshot(plan);
    await plan.update(values, { transaction });
    const after = snapshot(plan);
    const changed = FIELDS.filter((f) => String(before[f] ?? '') !== String(after[f] ?? ''));
    if (changed.length) {
      await audit.record(
        {
          ...actor,
          action: 'coffee_care_plan.updated',
          entityType: 'coffee_care_plan',
          entityId: plan.id,
          oldValues: Object.fromEntries(changed.map((f) => [f, before[f]])),
          newValues: Object.fromEntries(changed.map((f) => [f, after[f]])),
        },
        transaction
      );
    }
  });
  return getById(companyId, id);
}

async function remove(companyId, id, actor) {
  return sequelize.transaction(async (transaction) => {
    const plan = await findInCompany(CoffeeCarePlan, companyId, id, { lock: transaction.LOCK.UPDATE, transaction, notFoundMessage: NOT_FOUND });
    await audit.record({ ...actor, action: 'coffee_care_plan.deleted', entityType: 'coffee_care_plan', entityId: plan.id, oldValues: snapshot(plan) }, transaction);
    await plan.destroy({ transaction });
    return { id: plan.id };
  });
}

module.exports = { list, getById, create, update, remove, nextAfter };
