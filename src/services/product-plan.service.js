'use strict';

/**
 * Precios de los planes (Fase 23, tarea 23.1).
 *
 * Reglas:
 * - Un precio = producto + plan + periodicidad + moneda (único). Subtotal +
 *   IVA por período (total > 0), moneda activa y categoría de INGRESO activa:
 *   es lo que copiará el servicio recurrente al activar una licencia (23.3).
 * - El plan debe estar en el manifiesto vigente del producto para crear o
 *   reactivar un precio. Si un manifiesto nuevo quita un plan, sus precios se
 *   conservan y se marcan `inManifest: false`.
 * - Producto retirado: no admite precios nuevos.
 * - Plan, periodicidad y moneda no cambian (se crea otro precio). Se editan
 *   importes, categoría, notas y activo/inactivo. No se borran.
 * - Cambiar un precio no cambia los servicios recurrentes ya creados.
 */
const { UniqueConstraintError } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, Category, Product, ProductManifest, ProductPlan } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { addDecimal, compareDecimal, divideDecimal } = require('../utils/decimal');
const { PLAN_CODES, PLAN_LABELS } = require('../constants/products');
const { SERVICE_BILLING_CYCLES, SERVICE_CYCLE_MONTHS } = require('../constants/contracts');
const currencyService = require('./currency.service');
const audit = require('./audit.service');
const { computeTotals, invalid } = require('./finance-document.helpers');

const FIELDS = ['planCode', 'billingCycle', 'currencyCode', 'subtotal', 'taxAmount', 'categoryId', 'isActive', 'notes'];
const NOT_FOUND = 'Precio no encontrado';

function serialize(price, manifest) {
  const plan = manifest?.plans?.[price.planCode];
  return {
    id: price.id,
    planCode: price.planCode,
    planName: plan?.name ?? PLAN_LABELS[price.planCode],
    inManifest: Boolean(plan),
    billingCycle: price.billingCycle,
    currencyCode: price.currencyCode,
    subtotal: price.subtotal,
    taxAmount: price.taxAmount,
    total: addDecimal(price.subtotal, price.taxAmount),
    // Equivalente mensual sin IVA (para comparar periodicidades y, luego, el MRR).
    monthlyAmount: divideDecimal(price.subtotal, String(SERVICE_CYCLE_MONTHS[price.billingCycle]), { bScale: 0, resultScale: 2 }),
    category: price.category ? { id: price.category.id, name: price.category.name } : null,
    isActive: price.isActive,
    notes: price.notes,
    createdAt: price.createdAt,
    updatedAt: price.updatedAt,
  };
}

const snapshot = (price) => Object.fromEntries(FIELDS.map((f) => [f, price[f] ?? null]));
const include = [{ model: Category, as: 'category', attributes: ['id', 'name'] }];
const order = [
  [sequelize.literal(`FIELD(plan_code, ${PLAN_CODES.map((c) => `'${c}'`).join(',')})`), 'ASC'],
  [sequelize.literal(`FIELD(billing_cycle, ${SERVICE_BILLING_CYCLES.map((c) => `'${c}'`).join(',')})`), 'ASC'],
  ['currencyCode', 'ASC'],
];

/** Producto (bloqueado si se pide) y el contenido de su manifiesto vigente. */
async function loadProduct(companyId, productId, transaction, { lock = false } = {}) {
  const product = await findInCompany(Product, companyId, productId, {
    transaction,
    notFoundMessage: 'Producto no encontrado',
    ...(lock ? { lock: transaction.LOCK.UPDATE } : {}),
  });
  const current = product.currentManifestId ? await ProductManifest.findByPk(product.currentManifestId, { attributes: ['content'], transaction }) : null;
  return { product, manifest: current?.content ?? null };
}

/** Precios de un producto, con el manifiesto vigente para nombrar sus planes. */
async function listFor(companyId, productId, manifest, { includeInactive = false } = {}) {
  const where = { companyId, productId };
  if (!includeInactive) where.isActive = true;
  const rows = await ProductPlan.findAll({ where, include, order });
  return rows.map((row) => serialize(row, manifest));
}

async function list(companyId, productId, filters) {
  const { product, manifest } = await loadProduct(companyId, productId);
  return listFor(companyId, product.id, manifest, filters);
}

async function assertCategory(companyId, categoryId, transaction) {
  const category = await Category.findOne({ where: tenantWhere(companyId, { id: categoryId }), transaction });
  if (!category) throw invalid('categoryId', 'La categoría no existe en la empresa');
  if (category.type !== 'income') throw invalid('categoryId', 'Debe ser una categoría de ingreso');
  if (!category.isActive) throw invalid('categoryId', 'La categoría está inactiva');
}

function assertPlanInManifest(manifest, planCode) {
  if (!manifest) throw invalid('planCode', 'El producto aún no tiene manifiesto: súbelo antes de ponerle precios a sus planes');
  if (!manifest.plans[planCode]) {
    const declared = PLAN_CODES.filter((c) => manifest.plans[c]).join(', ');
    throw invalid('planCode', `El manifiesto vigente no declara el plan "${planCode}" (declara: ${declared})`);
  }
}

const duplicate = () =>
  AppError.conflict('Ya existe un precio para ese plan, periodicidad y moneda: edítalo en lugar de crear otro', [{ field: 'planCode', message: 'Precio repetido' }]);

async function create(companyId, productId, data, actor) {
  try {
    return await sequelize.transaction(async (transaction) => {
      const { product, manifest } = await loadProduct(companyId, productId, transaction, { lock: true });
      if (product.status === 'retired') throw AppError.conflict('El producto está retirado: no admite precios nuevos');
      assertPlanInManifest(manifest, data.planCode);
      await currencyService.assertActiveCurrency(companyId, data.currencyCode, transaction);
      await assertCategory(companyId, data.categoryId, transaction);
      const exists = await ProductPlan.findOne({
        where: { productId: product.id, planCode: data.planCode, billingCycle: data.billingCycle, currencyCode: data.currencyCode },
        transaction,
      });
      if (exists) throw duplicate();

      const { subtotal, taxAmount } = computeTotals(data);
      const price = await ProductPlan.create(
        {
          companyId,
          productId: product.id,
          planCode: data.planCode,
          billingCycle: data.billingCycle,
          currencyCode: data.currencyCode,
          subtotal,
          taxAmount,
          categoryId: data.categoryId,
          isActive: true,
          notes: data.notes ?? null,
        },
        { transaction }
      );
      await audit.record(
        { ...actor, action: 'product_plan.created', entityType: 'product_plan', entityId: price.id, newValues: { productId: product.id, ...snapshot(price) } },
        transaction
      );
      await price.reload({ include, transaction });
      return serialize(price, manifest);
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw duplicate();
    throw error;
  }
}

/** data: { subtotal?, taxAmount?, categoryId?, isActive?, notes? } */
async function update(companyId, productId, priceId, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const { product, manifest } = await loadProduct(companyId, productId, transaction);
    const price = await ProductPlan.findOne({
      where: { companyId, productId: product.id, id: priceId },
      lock: transaction.LOCK.UPDATE,
      transaction,
    });
    if (!price) throw AppError.notFound(NOT_FOUND);
    const before = snapshot(price);

    const requested = Object.fromEntries(['subtotal', 'taxAmount', 'categoryId', 'isActive', 'notes'].filter((f) => data[f] !== undefined).map((f) => [f, data[f] ?? null]));
    if ('subtotal' in requested || 'taxAmount' in requested) {
      const totals = computeTotals({ subtotal: requested.subtotal ?? before.subtotal, taxAmount: requested.taxAmount ?? before.taxAmount });
      requested.subtotal = totals.subtotal;
      requested.taxAmount = totals.taxAmount;
    }
    const changes = Object.fromEntries(
      Object.entries(requested).filter(([f, value]) => (['subtotal', 'taxAmount'].includes(f) ? compareDecimal(value, before[f]) !== 0 : value !== before[f]))
    );
    if (changes.categoryId) await assertCategory(companyId, changes.categoryId, transaction);
    if (changes.isActive === true) {
      if (product.status === 'retired') throw AppError.conflict('El producto está retirado: sus precios no se reactivan');
      assertPlanInManifest(manifest, price.planCode);
    }

    const diff = audit.diffValues(before, { ...before, ...changes }, Object.keys(changes));
    if (diff) {
      await price.update(changes, { transaction });
      await audit.record({ ...actor, action: 'product_plan.updated', entityType: 'product_plan', entityId: price.id, ...diff }, transaction);
    }
    await price.reload({ include, transaction });
    return serialize(price, manifest);
  });
}

module.exports = { list, listFor, create, update };
