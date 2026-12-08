'use strict';

/**
 * Categorías de ingresos y gastos.
 *
 * Reglas:
 * - Máximo dos niveles: una subcategoría no puede tener subcategorías.
 * - Una subcategoría tiene el mismo tipo (ingreso/gasto) que su categoría padre.
 * - No se repite el nombre en el mismo nivel (sin distinguir mayúsculas ni tildes).
 * - El tipo y el padre no cambian después de crearla (los movimientos ya
 *   clasificados no deben cambiar de significado).
 * - No se borran: se desactivan. No se puede desactivar una categoría con
 *   subcategorías activas, ni activar una subcategoría con el padre inactivo.
 * - Crear y modificar queda en auditoría.
 */
const { UniqueConstraintError } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, Category } = require('../api/models');
const { findInCompany, tenantWhere } = require('../utils/tenant');
const audit = require('./audit.service');

const TYPE_LABEL = { income: 'ingreso', expense: 'gasto' };
const EDITABLE_FIELDS = ['name', 'description', 'sortOrder', 'isActive'];

function serialize(category) {
  return {
    id: category.id,
    type: category.type,
    parentId: category.parentId,
    name: category.name,
    description: category.description,
    isSystem: category.isSystem,
    isActive: category.isActive,
    sortOrder: category.sortOrder,
  };
}

const bySortThenName = (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'es');

const duplicateName = (name) =>
  AppError.conflict(`Ya existe una categoría llamada "${name}" en ese nivel`);

const invalid = (field, message) => AppError.validation([{ field, location: 'body', message }]);

/** Árbol: categorías de primer nivel con sus subcategorías en `children`. */
async function listTree(companyId, { type, includeInactive = false } = {}) {
  const where = tenantWhere(companyId);
  if (type) where.type = type;
  if (!includeInactive) where.isActive = true;

  const rows = (await Category.findAll({ where })).map(serialize);
  const roots = rows.filter((c) => !c.parentId).sort(bySortThenName);
  return roots.map((root) => ({
    ...root,
    children: rows.filter((c) => c.parentId === root.id).sort(bySortThenName),
  }));
}

async function create(companyId, data, actor) {
  try {
    return await sequelize.transaction(async (transaction) => {
      let { type } = data;

      if (data.parentId) {
        const parent = await findInCompany(Category, companyId, data.parentId, {
          transaction,
          notFoundMessage: 'La categoría padre no existe',
        });
        if (parent.parentId) {
          throw invalid('parentId', 'Solo se permiten dos niveles: una subcategoría no puede tener subcategorías');
        }
        if (!parent.isActive) throw invalid('parentId', 'La categoría padre está inactiva');
        if (type && type !== parent.type) {
          throw invalid('type', `La subcategoría debe ser de ${TYPE_LABEL[parent.type]}, como su categoría padre`);
        }
        type = parent.type;
      }
      if (!type) throw invalid('type', 'Indica si la categoría es de ingreso o de gasto');

      let { sortOrder } = data;
      if (sortOrder === undefined) {
        const max = await Category.max('sortOrder', {
          where: tenantWhere(companyId, { type, parentId: data.parentId ?? null }),
          transaction,
        });
        sortOrder = (max ?? 0) + 10;
      }

      const category = await Category.create(
        {
          companyId,
          type,
          parentId: data.parentId ?? null,
          name: data.name,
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
          action: 'category.created',
          entityType: 'category',
          entityId: category.id,
          newValues: serialize(category),
        },
        transaction
      );
      return serialize(category);
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw duplicateName(data.name);
    throw error;
  }
}

async function update(companyId, id, data, actor) {
  try {
    return await sequelize.transaction(async (transaction) => {
      const category = await findInCompany(Category, companyId, id, {
        lock: transaction.LOCK.UPDATE,
        transaction,
        notFoundMessage: 'Categoría no encontrada',
      });

      const changes = Object.fromEntries(
        EDITABLE_FIELDS.filter((field) => data[field] !== undefined).map((field) => [field, data[field]])
      );

      if (changes.isActive === false && category.isActive) {
        const activeChildren = await Category.count({
          where: tenantWhere(companyId, { parentId: category.id, isActive: true }),
          transaction,
        });
        if (activeChildren > 0) {
          throw AppError.conflict(
            `No puedes desactivar "${category.name}" mientras tenga ${activeChildren} subcategoría(s) activa(s)`
          );
        }
      }

      if (changes.isActive === true && !category.isActive && category.parentId) {
        const parent = await Category.findByPk(category.parentId, { transaction });
        if (!parent.isActive) {
          throw AppError.conflict(`Primero activa la categoría padre "${parent.name}"`);
        }
      }

      const before = serialize(category);
      const diff = audit.diffValues(before, { ...before, ...changes }, Object.keys(changes));
      if (!diff) return before;

      await category.update(changes, { transaction });
      await audit.record(
        { ...actor, action: 'category.updated', entityType: 'category', entityId: category.id, ...diff },
        transaction
      );
      return serialize(category);
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw duplicateName(data.name);
    throw error;
  }
}

module.exports = { listTree, create, update };
