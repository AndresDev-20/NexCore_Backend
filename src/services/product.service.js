'use strict';

/**
 * Catálogo de productos (Fase 23, tarea 23.1).
 *
 * Reglas:
 * - Código único por empresa, en minúsculas: es el `productCode` del
 *   manifiesto y de las instalaciones. Cambia solo mientras el producto no
 *   tenga manifiestos (después, 409).
 * - Proyecto opcional: el proyecto de la empresa que desarrolla el producto.
 * - Estados: active ↔ retired (con fecha). Retirado: no admite precios nuevos
 *   (ni, desde 23.2–23.3, instalaciones ni licencias nuevas). Nada se borra.
 * - Los planes (funcionalidades y límites) vienen del manifiesto vigente; los
 *   precios los define Nexoon (product-plan.service).
 */
const { Op, UniqueConstraintError } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, Product, ProductManifest, ProductPlan, Project } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { PLAN_CODES } = require('../constants/products');
const manifests = require('./product-manifest.service');
const prices = require('./product-plan.service');
const audit = require('./audit.service');
const { today, invalid } = require('./finance-document.helpers');

const FIELDS = ['code', 'name', 'description', 'projectId', 'status', 'retiredOn'];
const NOT_FOUND = 'Producto no encontrado';

const include = [
  { model: Project, as: 'project', attributes: ['id', 'code', 'name'] },
  { model: ProductManifest, as: 'currentManifest', attributes: ['id', 'productVersion', 'trialDays', 'receivedAt', 'source', 'content'] },
];

function serialize(product, extra = {}) {
  const manifest = product.currentManifest;
  return {
    id: product.id,
    code: product.code,
    name: product.name,
    description: product.description,
    project: product.project ? { id: product.project.id, code: product.project.code, name: product.project.name } : null,
    status: product.status,
    retiredOn: product.retiredOn,
    currentManifest: manifest
      ? {
          id: manifest.id,
          productVersion: manifest.productVersion,
          trialDays: manifest.trialDays,
          source: manifest.source,
          receivedAt: manifest.receivedAt,
          planCodes: PLAN_CODES.filter((code) => manifest.content.plans[code]),
        }
      : null,
    ...extra,
    createdAt: product.createdAt,
    updatedAt: product.updatedAt,
  };
}

const snapshot = (product) => Object.fromEntries(FIELDS.map((f) => [f, product[f] ?? null]));

async function assertProject(companyId, projectId, transaction) {
  const project = await Project.findOne({ where: tenantWhere(companyId, { id: projectId }), transaction });
  if (!project) throw invalid('projectId', 'El proyecto no existe en la empresa');
  if (project.archivedAt) throw invalid('projectId', 'El proyecto está archivado');
}

const duplicateCode = (code) => AppError.conflict(`Ya existe un producto con el código "${code}"`, [{ field: 'code', message: 'Código en uso' }]);

/**
 * Listado: por defecto activos; `status` filtra uno, `includeRetired` incluye
 * los retirados; `projectId` los de un proyecto. Búsqueda por código o nombre. Incluye cuántos precios activos tiene.
 */
async function list(companyId, filters) {
  const { page, limit, offset } = getPagination(filters);
  const where = tenantWhere(companyId);
  if (filters.status) where.status = filters.status;
  else if (!filters.includeRetired) where.status = 'active';
  if (filters.projectId) where.projectId = filters.projectId;
  if (filters.search) {
    const term = `%${filters.search}%`;
    where[Op.or] = [{ code: { [Op.like]: term } }, { name: { [Op.like]: term } }];
  }
  const { rows, count } = await Product.findAndCountAll({ where, include, order: [['name', 'ASC']], limit, offset, distinct: true });

  const counts = rows.length
    ? await ProductPlan.findAll({
        where: { companyId, productId: rows.map((r) => r.id), isActive: true },
        attributes: ['productId', [sequelize.fn('COUNT', sequelize.col('id')), 'total']],
        group: ['productId'],
        raw: true,
      })
    : [];
  const priceCount = new Map(counts.map((c) => [c.productId, Number(c.total)]));
  return {
    rows: rows.map((row) => serialize(row, { activePriceCount: priceCount.get(row.id) ?? 0 })),
    meta: buildPaginationMeta({ total: count, page, limit }),
  };
}

/** Detalle: datos, manifiesto vigente con sus planes resueltos y los precios de cada plan. */
async function getById(companyId, id) {
  const product = await findInCompany(Product, companyId, id, { include, notFoundMessage: NOT_FOUND });
  const manifest = product.currentManifest?.content ?? null;
  const priceRows = await prices.listFor(companyId, product.id, manifest, { includeInactive: true });
  const plans = manifests.describePlans(manifest).map((plan) => ({ ...plan, prices: priceRows.filter((p) => p.planCode === plan.code) }));
  return serialize(product, {
    manifest: manifest ? { features: manifest.features, limits: manifest.limits, usageMetrics: manifest.usageMetrics } : null,
    plans,
    // Precios de planes que ya no están en el manifiesto vigente (se conservan, inactivos o no).
    orphanPrices: priceRows.filter((p) => !p.inManifest),
  });
}

async function create(companyId, data, actor) {
  try {
    return await sequelize.transaction(async (transaction) => {
      const exists = await Product.findOne({ where: tenantWhere(companyId, { code: data.code }), transaction });
      if (exists) throw duplicateCode(data.code);
      if (data.projectId) await assertProject(companyId, data.projectId, transaction);

      const product = await Product.create(
        { companyId, code: data.code, name: data.name, description: data.description ?? null, projectId: data.projectId ?? null, status: 'active' },
        { transaction }
      );
      await audit.record({ ...actor, action: 'product.created', entityType: 'product', entityId: product.id, newValues: snapshot(product) }, transaction);
      return product.id;
    }).then((id) => getById(companyId, id));
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw duplicateCode(data.code);
    throw error;
  }
}

/** Edita datos y estado (retirar / reactivar). data: { code?, name?, description?, projectId?, status? } */
async function update(companyId, id, data, actor) {
  try {
    await sequelize.transaction(async (transaction) => {
      const product = await findInCompany(Product, companyId, id, { transaction, lock: transaction.LOCK.UPDATE, notFoundMessage: NOT_FOUND });
      const before = snapshot(product);
      const changes = Object.fromEntries(
        ['code', 'name', 'description', 'projectId', 'status'].filter((f) => data[f] !== undefined && (data[f] ?? null) !== before[f]).map((f) => [f, data[f] ?? null])
      );

      if ('code' in changes) {
        if (product.currentManifestId || (await ProductManifest.count({ where: { productId: product.id }, transaction })) > 0) {
          throw AppError.conflict('El producto ya tiene manifiestos: su código no cambia (es el productCode de sus instalaciones)', [
            { field: 'code', message: 'No editable' },
          ]);
        }
        const taken = await Product.findOne({ where: tenantWhere(companyId, { code: changes.code, id: { [Op.ne]: product.id } }), transaction });
        if (taken) throw duplicateCode(changes.code);
      }
      if (changes.projectId) await assertProject(companyId, changes.projectId, transaction);
      if ('status' in changes) changes.retiredOn = changes.status === 'retired' ? await today(companyId, transaction) : null;

      const diff = audit.diffValues(before, { ...before, ...changes }, Object.keys(changes));
      if (!diff) return;
      await product.update(changes, { transaction });
      const action = 'status' in changes ? (changes.status === 'retired' ? 'product.retired' : 'product.reactivated') : 'product.updated';
      await audit.record({ ...actor, action, entityType: 'product', entityId: product.id, ...diff }, transaction);
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw duplicateCode(data.code);
    throw error;
  }
  return getById(companyId, id);
}

module.exports = { list, getById, create, update };
