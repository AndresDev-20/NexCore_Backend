'use strict';

/**
 * Tasas de cambio (manuales) hacia la moneda base de la empresa.
 *
 * Reglas:
 * - Una tasa por moneda y día. Para corregirla se edita, no se crea otra.
 * - No se registran tasas para la moneda base (siempre vale 1).
 * - Solo para monedas activas de la empresa.
 * - La fecha de vigencia puede ser como máximo mañana (la TRM se publica el día anterior).
 * - Tasa vigente en una fecha = la de fecha más reciente que no sea posterior.
 * - Crear y editar queda en auditoría. Los movimientos financieros (Fase de
 *   Finanzas) guardarán su propia copia de la tasa usada.
 */
const { Op, UniqueConstraintError } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, ExchangeRate, User } = require('../api/models');
const { findInCompany, tenantWhere } = require('../utils/tenant');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { todayIn, addDays, daysBetween } = require('../utils/dates');
const { sameDecimal } = require('../utils/decimal');
const { getBaseCurrency, assertActiveCurrency } = require('./currency.service');
const audit = require('./audit.service');

const userInclude = (as) => ({ model: User, as, attributes: ['id', 'fullName'], paranoid: false });

function serialize(rate) {
  return {
    id: rate.id,
    currencyCode: rate.currencyCode,
    baseCurrency: rate.baseCurrency,
    rate: rate.rate,
    effectiveDate: rate.effectiveDate,
    source: rate.source,
    notes: rate.notes,
    createdBy: rate.creator ? { id: rate.creator.id, fullName: rate.creator.fullName } : null,
    updatedBy: rate.updater ? { id: rate.updater.id, fullName: rate.updater.fullName } : null,
    createdAt: rate.createdAt,
    updatedAt: rate.updatedAt,
  };
}

async function reloadFull(rate, transaction) {
  return rate.reload({ include: [userInclude('creator'), userInclude('updater')], transaction });
}

async function list(companyId, filters = {}) {
  const { page, limit, offset } = getPagination(filters);
  const where = tenantWhere(companyId);
  if (filters.currency) where.currencyCode = filters.currency;
  if (filters.from || filters.to) {
    where.effectiveDate = {};
    if (filters.from) where.effectiveDate[Op.gte] = filters.from;
    if (filters.to) where.effectiveDate[Op.lte] = filters.to;
  }

  const { rows, count } = await ExchangeRate.findAndCountAll({
    where,
    include: [userInclude('creator'), userInclude('updater')],
    order: [['effectiveDate', 'DESC'], ['currencyCode', 'ASC']],
    limit,
    offset,
  });
  return { rows: rows.map(serialize), meta: buildPaginationMeta({ total: count, page, limit }) };
}

async function create(companyId, data, actor) {
  const currencyCode = data.currencyCode.toUpperCase();

  try {
    return await sequelize.transaction(async (transaction) => {
      const company = await getBaseCurrency(companyId, transaction);

      if (currencyCode === company.baseCurrency) {
        throw AppError.validation([
          {
            field: 'currencyCode',
            location: 'body',
            message: `${currencyCode} es la moneda base: su tasa siempre es 1`,
          },
        ]);
      }
      await assertActiveCurrency(companyId, currencyCode, transaction);

      const maxDate = addDays(todayIn(company.timezone), 1);
      if (data.effectiveDate > maxDate) {
        throw AppError.validation([
          {
            field: 'effectiveDate',
            location: 'body',
            message: `La fecha de vigencia no puede ser posterior a ${maxDate}`,
          },
        ]);
      }

      const rate = await ExchangeRate.create(
        {
          companyId,
          currencyCode,
          baseCurrency: company.baseCurrency,
          rate: data.rate,
          effectiveDate: data.effectiveDate,
          source: 'manual',
          notes: data.notes ?? null,
          createdBy: actor.userId,
        },
        { transaction }
      );
      await reloadFull(rate, transaction);

      await audit.record(
        {
          ...actor,
          action: 'exchange_rate.created',
          entityType: 'exchange_rate',
          entityId: rate.id,
          newValues: {
            currencyCode,
            baseCurrency: rate.baseCurrency,
            rate: rate.rate,
            effectiveDate: rate.effectiveDate,
            notes: rate.notes,
          },
        },
        transaction
      );
      return serialize(rate);
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) {
      throw AppError.conflict(
        `Ya existe una tasa de ${currencyCode} vigente desde ${data.effectiveDate}. Edítala en lugar de crear otra.`
      );
    }
    throw error;
  }
}

async function update(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const rate = await findInCompany(ExchangeRate, companyId, id, {
      lock: transaction.LOCK.UPDATE,
      transaction,
      notFoundMessage: 'Tasa de cambio no encontrada',
    });

    const fields = ['rate', 'notes'].filter((field) => data[field] !== undefined);
    const before = { rate: rate.rate, notes: rate.notes };

    // Comparación decimal exacta: '4000.5' y '4000.500000' son la misma tasa.
    const changes = {};
    if (data.rate !== undefined && !sameDecimal(data.rate, rate.rate, 6)) changes.rate = data.rate;
    if (data.notes !== undefined && (data.notes ?? null) !== (rate.notes ?? null)) changes.notes = data.notes ?? null;

    if (fields.length === 0 || Object.keys(changes).length === 0) {
      await reloadFull(rate, transaction);
      return serialize(rate);
    }

    await rate.update({ ...changes, updatedBy: actor.userId }, { transaction });
    await reloadFull(rate, transaction);

    const after = { rate: rate.rate, notes: rate.notes };
    const diff = audit.diffValues(before, after, Object.keys(changes));
    await audit.record(
      { ...actor, action: 'exchange_rate.updated', entityType: 'exchange_rate', entityId: rate.id, ...diff },
      transaction
    );
    return serialize(rate);
  });
}

/**
 * Tasa vigente de `currencyCode` en `date` (por defecto hoy en la zona de la empresa).
 * Devuelve también cuántos días de antigüedad tiene, para advertir tasas viejas.
 */
async function getEffectiveRate(companyId, rawCode, date) {
  const currencyCode = String(rawCode).toUpperCase();
  const company = await getBaseCurrency(companyId);
  const onDate = date ?? todayIn(company.timezone);

  if (currencyCode === company.baseCurrency) {
    return {
      currencyCode,
      baseCurrency: company.baseCurrency,
      rate: '1.000000',
      effectiveDate: onDate,
      requestedDate: onDate,
      ageDays: 0,
      isBase: true,
    };
  }

  const rate = await ExchangeRate.findOne({
    where: tenantWhere(companyId, { currencyCode, effectiveDate: { [Op.lte]: onDate } }),
    order: [['effectiveDate', 'DESC']],
  });

  if (!rate) {
    throw new AppError(
      `No hay una tasa de ${currencyCode} registrada en o antes de ${onDate}`,
      404,
      'RATE_NOT_FOUND'
    );
  }

  return {
    id: rate.id,
    currencyCode,
    baseCurrency: rate.baseCurrency,
    rate: rate.rate,
    effectiveDate: rate.effectiveDate,
    requestedDate: onDate,
    ageDays: daysBetween(rate.effectiveDate, onDate),
    isBase: false,
  };
}

module.exports = { list, create, update, getEffectiveRate };
