'use strict';

/**
 * Métodos de pago.
 *
 * Reglas:
 * - Nombre único por empresa (sin distinguir mayúsculas ni tildes).
 * - No se borran: se desactivan (los pagos registrados los seguirán referenciando).
 * - Crear y modificar queda en auditoría.
 */
const { UniqueConstraintError } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, PaymentMethod } = require('../api/models');
const { findInCompany, tenantWhere } = require('../utils/tenant');
const audit = require('./audit.service');

const EDITABLE_FIELDS = ['name', 'type', 'description', 'sortOrder', 'isActive'];

function serialize(method) {
  return {
    id: method.id,
    name: method.name,
    type: method.type,
    description: method.description,
    isSystem: method.isSystem,
    isActive: method.isActive,
    sortOrder: method.sortOrder,
  };
}

const duplicateName = (name) => AppError.conflict(`Ya existe un método de pago llamado "${name}"`);

async function list(companyId, { includeInactive = false } = {}) {
  const where = tenantWhere(companyId);
  if (!includeInactive) where.isActive = true;
  const rows = await PaymentMethod.findAll({
    where,
    order: [['sortOrder', 'ASC'], ['name', 'ASC']],
  });
  return rows.map(serialize);
}

async function create(companyId, data, actor) {
  try {
    return await sequelize.transaction(async (transaction) => {
      let { sortOrder } = data;
      if (sortOrder === undefined) {
        const max = await PaymentMethod.max('sortOrder', { where: tenantWhere(companyId), transaction });
        sortOrder = (max ?? 0) + 10;
      }

      const method = await PaymentMethod.create(
        {
          companyId,
          name: data.name,
          type: data.type,
          description: data.description ?? null,
          sortOrder,
          isSystem: false,
          isActive: true,
        },
        { transaction }
      );

      await audit.record(
        {
          ...actor,
          action: 'payment_method.created',
          entityType: 'payment_method',
          entityId: method.id,
          newValues: serialize(method),
        },
        transaction
      );
      return serialize(method);
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw duplicateName(data.name);
    throw error;
  }
}

async function update(companyId, id, data, actor) {
  try {
    return await sequelize.transaction(async (transaction) => {
      const method = await findInCompany(PaymentMethod, companyId, id, {
        lock: transaction.LOCK.UPDATE,
        transaction,
        notFoundMessage: 'Método de pago no encontrado',
      });

      const changes = Object.fromEntries(
        EDITABLE_FIELDS.filter((field) => data[field] !== undefined).map((field) => [field, data[field]])
      );
      const before = serialize(method);
      const diff = audit.diffValues(before, { ...before, ...changes }, Object.keys(changes));
      if (!diff) return before;

      await method.update(changes, { transaction });
      await audit.record(
        { ...actor, action: 'payment_method.updated', entityType: 'payment_method', entityId: method.id, ...diff },
        transaction
      );
      return serialize(method);
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw duplicateName(data.name);
    throw error;
  }
}

module.exports = { list, create, update };
