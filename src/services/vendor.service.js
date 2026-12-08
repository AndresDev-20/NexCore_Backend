'use strict';

/**
 * Proveedores (Fase 13, tarea 13.1).
 *
 * Reglas:
 * - Identificación: tipo y número juntos, NIT con dígito de verificación
 *   correcto (misma regla que clientes) y sin repetirse en la empresa.
 * - La categoría habitual debe ser una categoría de GASTO activa de la empresa
 *   (se propondrá al registrar sus cuentas por pagar).
 * - No se borran (tendrán cuentas por pagar y pagos): se archivan. Un
 *   proveedor archivado no se modifica.
 * - Todo cambio queda en auditoría.
 */
const { Op, UniqueConstraintError } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, Category, Vendor } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { assertTaxId } = require('../utils/tax-id');
const audit = require('./audit.service');

const FIELDS = [
  'name', 'tradeName', 'taxIdType', 'taxId', 'taxIdDv', 'countryCode', 'city', 'email', 'phone',
  'website', 'defaultCategoryId', 'status', 'notes',
];

const SORT_FIELDS = { name: 'name', createdAt: 'createdAt' };

const categoryInclude = { model: Category, as: 'defaultCategory', attributes: ['id', 'name', 'parentId'] };

const invalid = (field, message) => AppError.validation([{ field, location: 'body', message }]);

function serialize(vendor) {
  return {
    id: vendor.id,
    name: vendor.name,
    tradeName: vendor.tradeName,
    taxIdType: vendor.taxIdType,
    taxId: vendor.taxId,
    taxIdDv: vendor.taxIdDv,
    countryCode: vendor.countryCode,
    city: vendor.city,
    email: vendor.email,
    phone: vendor.phone,
    website: vendor.website,
    defaultCategory: vendor.defaultCategory ? { id: vendor.defaultCategory.id, name: vendor.defaultCategory.name } : null,
    status: vendor.status,
    notes: vendor.notes,
    isArchived: Boolean(vendor.archivedAt),
    archivedAt: vendor.archivedAt,
    createdAt: vendor.createdAt,
    updatedAt: vendor.updatedAt,
  };
}

const snapshot = (vendor) => Object.fromEntries(FIELDS.map((f) => [f, vendor[f] ?? null]));

const duplicate = () =>
  AppError.conflict('Ya existe un proveedor con esa identificación', [{ field: 'taxId', message: 'Identificación ya registrada' }]);

async function assertExpenseCategory(companyId, categoryId, transaction) {
  if (!categoryId) return;
  const category = await Category.findOne({ where: tenantWhere(companyId, { id: categoryId }), transaction });
  if (!category) throw invalid('defaultCategoryId', 'La categoría no existe en la empresa');
  if (category.type !== 'expense') throw invalid('defaultCategoryId', 'Debe ser una categoría de gasto');
  if (!category.isActive) throw invalid('defaultCategoryId', 'La categoría está inactiva');
}

/* ------------------------------------------------------------------ */

async function list(companyId, filters) {
  const { page, limit, offset } = getPagination(filters);
  const where = tenantWhere(companyId);

  const archived = filters.archived ?? 'false';
  if (archived === 'false') where.archivedAt = null;
  if (archived === 'true') where.archivedAt = { [Op.ne]: null };
  if (filters.status) where.status = filters.status;
  if (filters.search) {
    const term = `%${filters.search}%`;
    where[Op.or] = [
      { name: { [Op.like]: term } },
      { tradeName: { [Op.like]: term } },
      { taxId: { [Op.like]: term } },
      { email: { [Op.like]: term } },
    ];
  }

  const sortField = SORT_FIELDS[filters.sort] ?? 'name';
  const order = filters.order === 'desc' ? 'DESC' : 'ASC';

  const { rows, count } = await Vendor.findAndCountAll({
    where,
    include: [categoryInclude],
    order: [[sortField, order], ['name', 'ASC']],
    limit,
    offset,
    distinct: true,
  });
  return { rows: rows.map(serialize), meta: buildPaginationMeta({ total: count, page, limit }) };
}

async function getById(companyId, id) {
  return serialize(await findInCompany(Vendor, companyId, id, { include: [categoryInclude], notFoundMessage: 'Proveedor no encontrado' }));
}

async function create(companyId, data, actor) {
  try {
    return await sequelize.transaction(async (transaction) => {
      const values = Object.fromEntries(FIELDS.map((f) => [f, data[f] ?? null]));
      values.countryCode = data.countryCode ?? 'CO';
      values.status = data.status ?? 'active';
      assertTaxId(values);
      await assertExpenseCategory(companyId, values.defaultCategoryId, transaction);

      const vendor = await Vendor.create({ companyId, ...values }, { transaction });
      await audit.record(
        { ...actor, action: 'vendor.created', entityType: 'vendor', entityId: vendor.id, newValues: snapshot(vendor) },
        transaction
      );
      await vendor.reload({ include: [categoryInclude], transaction });
      return serialize(vendor);
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw duplicate();
    throw error;
  }
}

async function update(companyId, id, data, actor) {
  try {
    return await sequelize.transaction(async (transaction) => {
      const vendor = await findInCompany(Vendor, companyId, id, {
        lock: transaction.LOCK.UPDATE,
        transaction,
        notFoundMessage: 'Proveedor no encontrado',
      });
      if (vendor.archivedAt) throw AppError.conflict('El proveedor está archivado: desarchívalo antes de modificarlo');

      const before = snapshot(vendor);
      const changes = Object.fromEntries(
        FIELDS.filter((f) => data[f] !== undefined && (data[f] ?? null) !== before[f]).map((f) => [f, data[f] ?? null])
      );
      if (changes.taxIdType !== undefined && changes.taxIdType !== 'NIT' && changes.taxIdDv === undefined) changes.taxIdDv = null;

      assertTaxId({ ...before, ...changes });
      if ('defaultCategoryId' in changes) await assertExpenseCategory(companyId, changes.defaultCategoryId, transaction);

      const diff = audit.diffValues(before, { ...before, ...changes }, Object.keys(changes));
      if (diff) {
        await vendor.update(changes, { transaction });
        await audit.record({ ...actor, action: 'vendor.updated', entityType: 'vendor', entityId: vendor.id, ...diff }, transaction);
      }
      await vendor.reload({ include: [categoryInclude], transaction });
      return serialize(vendor);
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw duplicate();
    throw error;
  }
}

async function setArchived(companyId, id, archived, actor) {
  return sequelize.transaction(async (transaction) => {
    const vendor = await findInCompany(Vendor, companyId, id, {
      lock: transaction.LOCK.UPDATE,
      transaction,
      notFoundMessage: 'Proveedor no encontrado',
    });
    if (Boolean(vendor.archivedAt) === archived) {
      throw AppError.conflict(archived ? 'El proveedor ya está archivado' : 'El proveedor no está archivado');
    }
    await vendor.update({ archivedAt: archived ? new Date() : null }, { transaction });
    await audit.record(
      {
        ...actor,
        action: archived ? 'vendor.archived' : 'vendor.unarchived',
        entityType: 'vendor',
        entityId: vendor.id,
        oldValues: { archived: !archived },
        newValues: { archived },
      },
      transaction
    );
    await vendor.reload({ include: [categoryInclude], transaction });
    return serialize(vendor);
  });
}

module.exports = { list, getById, create, update, setArchived };
