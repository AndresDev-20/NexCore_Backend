'use strict';

/**
 * Oportunidades comerciales y embudo de ventas (Fase 9, tarea 9.3).
 *
 * Reglas:
 * - Se crean en una etapa abierta (por defecto 'new'). La etapa solo cambia
 *   con POST /opportunities/:id/stage, donde se validan los cierres.
 * - La probabilidad se sugiere según la etapa y se puede ajustar mientras está
 *   abierta. Ganada = 100 %, perdida = 0 %.
 * - Ganar exige valor (se puede enviar en el mismo cambio de etapa). Si el
 *   cliente era prospecto o estaba inactivo, pasa a cliente en la misma
 *   transacción (un prospecto guarda la fecha de conversión = fecha de cierre).
 * - Perder exige motivo. Las cerradas se pueden reabrir (queda en auditoría);
 *   reabrir no devuelve al cliente a prospecto.
 * - En una oportunidad cerrada no se cambian valor, moneda ni probabilidad.
 * - La moneda por defecto es la base de la empresa y debe estar activa.
 * - Con el cliente archivado no se crean ni modifican oportunidades.
 * - Se pueden eliminar (clients.delete) salvo las ganadas.
 * - El embudo suma por moneda: no convierte (no se inventan tasas).
 * - Orden de bloqueo: primero el cliente y luego la oportunidad (igual que al
 *   archivar el cliente), para evitar bloqueos cruzados.
 */
const { Op, fn, col, literal } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, Client, Opportunity, User } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { todayIn } = require('../utils/dates');
const { sameDecimal } = require('../utils/decimal');
const { OPPORTUNITY_STAGES, OPEN_STAGES, CLOSED_STAGES, STAGE_PROBABILITY } = require('../constants/clients');
const currencyService = require('./currency.service');
const audit = require('./audit.service');

const FIELDS = [
  'clientId', 'title', 'description', 'stage', 'estimatedAmount', 'currencyCode', 'probability',
  'expectedCloseDate', 'closedAt', 'lostReason', 'ownerUserId',
];
const EDITABLE = ['title', 'description', 'estimatedAmount', 'currencyCode', 'probability', 'expectedCloseDate', 'ownerUserId'];
const LOCKED_WHEN_CLOSED = ['estimatedAmount', 'currencyCode', 'probability'];

const SORT_FIELDS = {
  expectedCloseDate: 'expectedCloseDate',
  createdAt: 'createdAt',
  estimatedAmount: 'estimatedAmount',
  title: 'title',
  closedAt: 'closedAt',
};

const includes = [
  { model: Client, as: 'client', attributes: ['id', 'name', 'status', 'archivedAt'] },
  { model: User, as: 'owner', attributes: ['id', 'fullName', 'username', 'status'], paranoid: false },
];

const invalid = (field, message) => AppError.validation([{ field, location: 'body', message }]);
const isClosed = (stage) => CLOSED_STAGES.includes(stage);

function serialize(opportunity) {
  return {
    id: opportunity.id,
    title: opportunity.title,
    description: opportunity.description,
    stage: opportunity.stage,
    isOpen: !isClosed(opportunity.stage),
    estimatedAmount: opportunity.estimatedAmount,
    currencyCode: opportunity.currencyCode,
    probability: opportunity.probability,
    expectedCloseDate: opportunity.expectedCloseDate,
    closedAt: opportunity.closedAt,
    lostReason: opportunity.lostReason,
    client: opportunity.client
      ? {
          id: opportunity.client.id,
          name: opportunity.client.name,
          status: opportunity.client.status,
          isArchived: Boolean(opportunity.client.archivedAt),
        }
      : null,
    owner: opportunity.owner
      ? {
          id: opportunity.owner.id,
          fullName: opportunity.owner.fullName,
          username: opportunity.owner.username,
          status: opportunity.owner.status,
        }
      : null,
    createdAt: opportunity.createdAt,
    updatedAt: opportunity.updatedAt,
  };
}

const snapshot = (opportunity) => Object.fromEntries(FIELDS.map((field) => [field, opportunity[field] ?? null]));

/** Cambios realmente distintos (los importes se comparan como decimales, no como texto). */
function realChanges(before, requested) {
  return Object.fromEntries(
    Object.entries(requested).filter(([field, value]) => {
      if (field === 'estimatedAmount' && value !== null && before[field] !== null) {
        return !sameDecimal(value, before[field], 2);
      }
      return value !== before[field];
    })
  );
}

async function lockClient(companyId, clientId, transaction, { field = 'clientId' } = {}) {
  const client = await Client.findOne({
    where: tenantWhere(companyId, { id: clientId }),
    lock: transaction.LOCK.UPDATE,
    transaction,
  });
  if (!client) throw invalid(field, 'El cliente no existe en la empresa');
  if (client.archivedAt) {
    throw AppError.conflict('El cliente está archivado: desarchívalo antes de gestionar sus oportunidades');
  }
  return client;
}

/** Busca la oportunidad, bloquea su cliente y luego la oportunidad (en ese orden). */
async function lockOpportunity(companyId, id, transaction) {
  const found = await findInCompany(Opportunity, companyId, id, {
    transaction,
    notFoundMessage: 'Oportunidad no encontrada',
  });
  const client = await lockClient(companyId, found.clientId, transaction);
  const opportunity = await Opportunity.findByPk(found.id, { lock: transaction.LOCK.UPDATE, transaction });
  return { client, opportunity };
}

async function assertOwner(companyId, ownerUserId, transaction) {
  if (!ownerUserId) return;
  const owner = await User.findOne({ where: tenantWhere(companyId, { id: ownerUserId }), transaction });
  if (!owner) throw invalid('ownerUserId', 'El responsable no existe en la empresa');
  if (owner.status !== 'active') throw invalid('ownerUserId', 'El responsable debe ser un usuario activo');
}

async function reload(opportunity, transaction) {
  await opportunity.reload({ include: includes, transaction });
  return serialize(opportunity);
}

/* ------------------------------------------------------------------ */

async function list(companyId, filters) {
  const { page, limit, offset } = getPagination(filters);
  const where = tenantWhere(companyId);

  if (filters.stage) where.stage = filters.stage;
  else if (filters.status === 'open') where.stage = OPEN_STAGES;
  else if (filters.status === 'closed') where.stage = CLOSED_STAGES;
  if (filters.clientId) where.clientId = filters.clientId;
  if (filters.ownerId) where.ownerUserId = filters.ownerId;
  if (filters.search) where.title = { [Op.like]: `%${filters.search}%` };
  if (filters.expectedFrom || filters.expectedTo) {
    where.expectedCloseDate = {
      ...(filters.expectedFrom ? { [Op.gte]: filters.expectedFrom } : {}),
      ...(filters.expectedTo ? { [Op.lte]: filters.expectedTo } : {}),
    };
  }

  if (filters.closedFrom || filters.closedTo) {
    where.closedAt = {
      ...(filters.closedFrom ? { [Op.gte]: filters.closedFrom } : {}),
      ...(filters.closedTo ? { [Op.lte]: filters.closedTo } : {}),
    };
  }

  const sortField = SORT_FIELDS[filters.sort] ?? 'createdAt';
  const order = filters.order === 'asc' ? 'ASC' : filters.order === 'desc' ? 'DESC' : sortField === 'createdAt' ? 'DESC' : 'ASC';

  const { rows, count } = await Opportunity.findAndCountAll({
    where,
    include: includes,
    order: [[sortField, order], ['createdAt', 'DESC']],
    limit,
    offset,
    distinct: true,
  });
  return { rows: rows.map(serialize), meta: buildPaginationMeta({ total: count, page, limit }) };
}

async function getById(companyId, id) {
  const opportunity = await findInCompany(Opportunity, companyId, id, {
    include: includes,
    notFoundMessage: 'Oportunidad no encontrada',
  });
  return serialize(opportunity);
}

async function create(companyId, data, actor) {
  return sequelize.transaction(async (transaction) => {
    await lockClient(companyId, data.clientId, transaction);
    const { baseCurrency } = await currencyService.getBaseCurrency(companyId, transaction);

    const stage = data.stage ?? 'new';
    const values = {
      clientId: data.clientId,
      title: data.title,
      description: data.description ?? null,
      stage,
      estimatedAmount: data.estimatedAmount ?? null,
      currencyCode: data.currencyCode ?? baseCurrency,
      probability: data.probability ?? STAGE_PROBABILITY[stage],
      expectedCloseDate: data.expectedCloseDate ?? null,
      closedAt: null,
      lostReason: null,
      ownerUserId: data.ownerUserId ?? null,
    };

    await currencyService.assertActiveCurrency(companyId, values.currencyCode, transaction);
    await assertOwner(companyId, values.ownerUserId, transaction);

    const opportunity = await Opportunity.create({ companyId, ...values }, { transaction });
    await audit.record(
      {
        ...actor,
        action: 'opportunity.created',
        entityType: 'opportunity',
        entityId: opportunity.id,
        newValues: snapshot(opportunity),
      },
      transaction
    );
    return reload(opportunity, transaction);
  });
}

async function update(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const { opportunity } = await lockOpportunity(companyId, id, transaction);
    const before = snapshot(opportunity);

    const requested = Object.fromEntries(
      EDITABLE.filter((field) => data[field] !== undefined).map((field) => [field, data[field] ?? null])
    );
    const changes = realChanges(before, requested);

    if (isClosed(before.stage)) {
      const blocked = LOCKED_WHEN_CLOSED.find((field) => field in changes);
      if (blocked) {
        throw AppError.conflict('La oportunidad está cerrada: reábrela para cambiar el valor, la moneda o la probabilidad', [
          { field: blocked, message: 'Oportunidad cerrada' },
        ]);
      }
    }
    if ('currencyCode' in changes) await currencyService.assertActiveCurrency(companyId, changes.currencyCode, transaction);
    if ('ownerUserId' in changes) await assertOwner(companyId, changes.ownerUserId, transaction);

    const diff = audit.diffValues(before, { ...before, ...changes }, Object.keys(changes));
    if (diff) {
      await opportunity.update(changes, { transaction });
      await audit.record(
        { ...actor, action: 'opportunity.updated', entityType: 'opportunity', entityId: opportunity.id, ...diff },
        transaction
      );
    }
    return reload(opportunity, transaction);
  });
}

/**
 * Cambia la etapa. data: { stage, probability?, lostReason?, estimatedAmount?, closedAt? }
 */
async function changeStage(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const { client, opportunity } = await lockOpportunity(companyId, id, transaction);
    const before = snapshot(opportunity);
    const { stage } = data;

    if (stage === before.stage) throw AppError.conflict('La oportunidad ya está en esa etapa');

    const { timezone } = await currencyService.getBaseCurrency(companyId, transaction);
    const today = todayIn(timezone);
    const changes = { stage };

    if (isClosed(stage)) {
      if (data.probability !== undefined) {
        throw invalid('probability', 'La probabilidad de una oportunidad cerrada es fija (ganada 100 %, perdida 0 %)');
      }
      const closedAt = data.closedAt ?? today;
      if (closedAt > today) throw invalid('closedAt', 'La fecha de cierre no puede ser futura');
      changes.closedAt = closedAt;
      changes.probability = STAGE_PROBABILITY[stage];

      if (stage === 'won') {
        if (data.estimatedAmount !== undefined) changes.estimatedAmount = data.estimatedAmount;
        const amount = changes.estimatedAmount !== undefined ? changes.estimatedAmount : before.estimatedAmount;
        if (amount === null) throw invalid('estimatedAmount', 'Para ganar la oportunidad indica su valor');
        changes.lostReason = null;
      } else {
        if (!data.lostReason) throw invalid('lostReason', 'Indica el motivo por el que se perdió');
        changes.lostReason = data.lostReason;
      }
    } else {
      // Etapa abierta (avanzar, retroceder o reabrir una cerrada).
      if (data.lostReason !== undefined) throw invalid('lostReason', 'El motivo solo aplica al perder la oportunidad');
      changes.probability = data.probability ?? STAGE_PROBABILITY[stage];
      changes.closedAt = null;
      changes.lostReason = null;
    }

    const diff = audit.diffValues(before, { ...before, ...changes }, Object.keys(changes));
    await opportunity.update(changes, { transaction });
    await audit.record(
      {
        ...actor,
        action: isClosed(stage) ? `opportunity.${stage}` : isClosed(before.stage) ? 'opportunity.reopened' : 'opportunity.stage_changed',
        entityType: 'opportunity',
        entityId: opportunity.id,
        ...diff,
      },
      transaction
    );

    // Ganar convierte al prospecto (o reactiva al cliente inactivo).
    if (stage === 'won' && client.status !== 'client') {
      const clientChanges = { status: 'client' };
      if (!client.becameClientAt) clientChanges.becameClientAt = changes.closedAt;
      const clientBefore = { status: client.status, becameClientAt: client.becameClientAt ?? null };
      await client.update(clientChanges, { transaction });
      await audit.record(
        {
          ...actor,
          action: 'client.updated',
          entityType: 'client',
          entityId: client.id,
          ...audit.diffValues(clientBefore, { ...clientBefore, ...clientChanges }, Object.keys(clientChanges)),
        },
        transaction
      );
    }

    return reload(opportunity, transaction);
  });
}

async function remove(companyId, id, actor) {
  return sequelize.transaction(async (transaction) => {
    const { opportunity } = await lockOpportunity(companyId, id, transaction);
    if (opportunity.stage === 'won') {
      throw AppError.conflict('Una oportunidad ganada no se elimina: es parte del historial comercial del cliente');
    }
    const oldValues = snapshot(opportunity);
    await opportunity.destroy({ transaction });
    await audit.record(
      { ...actor, action: 'opportunity.deleted', entityType: 'opportunity', entityId: opportunity.id, oldValues },
      transaction
    );
  });
}

/**
 * Embudo: cantidad por etapa y totales por moneda (valor y valor ponderado por
 * probabilidad). Las ganadas/perdidas se pueden limitar por fecha de cierre.
 */
async function pipeline(companyId, filters) {
  const where = tenantWhere(companyId);
  if (filters.ownerId) where.ownerUserId = filters.ownerId;
  if (filters.clientId) where.clientId = filters.clientId;
  if (filters.closedFrom || filters.closedTo) {
    const closedRange = {
      ...(filters.closedFrom ? { [Op.gte]: filters.closedFrom } : {}),
      ...(filters.closedTo ? { [Op.lte]: filters.closedTo } : {}),
    };
    where[Op.or] = [{ stage: OPEN_STAGES }, { closedAt: closedRange }];
  }

  const rows = await Opportunity.findAll({
    where,
    attributes: [
      'stage',
      'currencyCode',
      [fn('COUNT', col('id')), 'count'],
      [fn('COUNT', col('estimated_amount')), 'withAmount'],
      [fn('SUM', col('estimated_amount')), 'amount'],
      [literal('ROUND(SUM(estimated_amount * probability / 100), 2)'), 'weightedAmount'],
    ],
    group: ['stage', 'currencyCode'],
    order: [['currencyCode', 'ASC']],
    raw: true,
  });

  const stages = OPPORTUNITY_STAGES.map((stage) => {
    const group = rows.filter((row) => row.stage === stage);
    return {
      stage,
      count: group.reduce((total, row) => total + Number(row.count), 0),
      totals: group
        .filter((row) => Number(row.withAmount) > 0)
        .map((row) => ({ currencyCode: row.currencyCode, amount: row.amount, weightedAmount: row.weightedAmount })),
    };
  });

  // Totales de lo abierto por moneda (sumados en SQL para no perder precisión).
  const openRows = await Opportunity.findAll({
    where: { ...tenantWhere(companyId), ...(filters.ownerId ? { ownerUserId: filters.ownerId } : {}), ...(filters.clientId ? { clientId: filters.clientId } : {}), stage: OPEN_STAGES },
    attributes: [
      'currencyCode',
      [fn('SUM', col('estimated_amount')), 'amount'],
      [literal('ROUND(SUM(estimated_amount * probability / 100), 2)'), 'weightedAmount'],
    ],
    group: ['currencyCode'],
    having: literal('COUNT(estimated_amount) > 0'),
    order: [['currencyCode', 'ASC']],
    raw: true,
  });

  return {
    stages,
    open: {
      count: stages.filter((s) => OPEN_STAGES.includes(s.stage)).reduce((total, s) => total + s.count, 0),
      totals: openRows.map((row) => ({ currencyCode: row.currencyCode, amount: row.amount, weightedAmount: row.weightedAmount })),
    },
  };
}

module.exports = { list, getById, create, update, changeStage, remove, pipeline };
