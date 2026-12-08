'use strict';

/**
 * Manifiestos de los productos (Fase 23, tarea 23.1).
 * Formato: docs/integrations/LICENSING_CONTRACT.md, sección 3.
 *
 * - `validateManifest` revisa el JSON completo y devuelve una versión
 *   NORMALIZADA (solo los campos del contrato, en un orden fijo) y su hash
 *   SHA-256: dos manifiestos con el mismo contenido tienen el mismo hash
 *   aunque cambien los espacios o el orden de las claves.
 * - `resolvePlan` convierte un plan en sus funcionalidades y límites reales
 *   ("*" = todas las funcionalidades): es lo que viajará en la licencia (23.3).
 * - `receive` guarda un manifiesto nuevo (o reconoce uno ya conocido) y lo
 *   deja como vigente del producto solo si es NUEVO; reenviar uno anterior no
 *   lo cambia. Los que envían instalaciones de staging o desarrollo se
 *   guardan, pero solo pasan a vigente si el producto aún no tiene uno.
 *   Los manifiestos nunca se modifican ni se borran.
 */
const { createHash } = require('node:crypto');
const AppError = require('../utils/AppError');
const { sequelize, Product, ProductManifest, User } = require('../api/models');
const { findInCompany } = require('../utils/tenant');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { MANIFEST_LIMITS, MANIFEST_VERSION, PLAN_CODES } = require('../constants/products');
const audit = require('./audit.service');

const FEATURE_KEY = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/;
const SIMPLE_KEY = /^[a-z][a-z0-9_]{0,59}$/;
const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}([-+][0-9A-Za-z.-]{1,30})?$/;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** JSON con las claves ordenadas (base del hash). */
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

const hashOf = (manifest) => createHash('sha256').update(canonicalJson(manifest)).digest('hex');

/**
 * Valida y normaliza un manifiesto. Lanza 422 con TODOS los errores
 * encontrados (campo con su ruta: `plans.basic.features[1]`).
 * options.productCode: si se indica, el manifiesto debe ser de ese producto.
 */
function validateManifest(raw, { productCode } = {}) {
  const errors = [];
  const fail = (field, message) => errors.push({ field: `manifest.${field}`, location: 'body', message });
  const text = (value, field, label, { min = 1, max }) => {
    if (typeof value !== 'string' || value.trim().length < min || value.trim().length > max) {
      fail(field, `${label} debe ser texto de ${min} a ${max} caracteres`);
      return null;
    }
    return value.trim();
  };

  if (!isObject(raw)) {
    throw AppError.validation([{ field: 'manifest', location: 'body', message: 'El manifiesto debe ser un objeto JSON' }], 'El manifiesto no es válido');
  }
  if (Buffer.byteLength(JSON.stringify(raw)) > MANIFEST_LIMITS.maxBytes) {
    throw AppError.validation(
      [{ field: 'manifest', location: 'body', message: `El manifiesto supera ${MANIFEST_LIMITS.maxBytes / 1024} KB` }],
      'El manifiesto no es válido'
    );
  }

  if (raw.manifestVersion !== MANIFEST_VERSION) fail('manifestVersion', `Solo se admite manifestVersion ${MANIFEST_VERSION}`);

  const code = typeof raw.productCode === 'string' ? raw.productCode.trim() : null;
  if (!code || !/^[a-z][a-z0-9_-]{1,39}$/.test(code)) fail('productCode', 'productCode debe ir en minúsculas (letras, números, - o _), de 2 a 40 caracteres');
  else if (productCode && code !== productCode) fail('productCode', `El manifiesto es de "${code}", no de "${productCode}"`);

  const productName = text(raw.productName, 'productName', 'productName', { max: 120 });
  const productVersion = typeof raw.productVersion === 'string' ? raw.productVersion.trim() : null;
  if (!productVersion || !VERSION.test(productVersion)) fail('productVersion', 'productVersion debe tener el formato 1.2.3 (opcionalmente -beta.1)');

  const trialDays = raw.trialDays ?? 0;
  if (!Number.isInteger(trialDays) || trialDays < 0 || trialDays > MANIFEST_LIMITS.maxTrialDays) {
    fail('trialDays', `trialDays debe ser un entero entre 0 y ${MANIFEST_LIMITS.maxTrialDays}`);
  }

  // Funcionalidades
  const features = [];
  const featureKeys = new Set();
  if (!Array.isArray(raw.features) || raw.features.length === 0) fail('features', 'features debe ser una lista con al menos una funcionalidad');
  else if (raw.features.length > MANIFEST_LIMITS.maxFeatures) fail('features', `Máximo ${MANIFEST_LIMITS.maxFeatures} funcionalidades`);
  else {
    raw.features.forEach((item, i) => {
      const path = `features[${i}]`;
      if (!isObject(item)) return fail(path, 'Cada funcionalidad es un objeto { key, name, description }');
      const key = typeof item.key === 'string' ? item.key.trim() : '';
      if (!FEATURE_KEY.test(key) || key.length > 100) return fail(`${path}.key`, 'La clave va en minúsculas con puntos (p. ej. inventory.multi_warehouse), máximo 100 caracteres');
      if (featureKeys.has(key)) return fail(`${path}.key`, `La funcionalidad "${key}" está repetida`);
      featureKeys.add(key);
      const name = text(item.name, `${path}.name`, 'El nombre', { max: 120 });
      let description = null;
      if (item.description !== undefined && item.description !== null) description = text(item.description, `${path}.description`, 'La descripción', { min: 0, max: 500 }) || null;
      features.push({ key, name, description });
    });
  }

  // Límites
  const limits = [];
  const limitKeys = new Set();
  const rawLimits = raw.limits ?? [];
  if (!Array.isArray(rawLimits)) fail('limits', 'limits debe ser una lista');
  else if (rawLimits.length > MANIFEST_LIMITS.maxLimits) fail('limits', `Máximo ${MANIFEST_LIMITS.maxLimits} límites`);
  else {
    rawLimits.forEach((item, i) => {
      const path = `limits[${i}]`;
      if (!isObject(item)) return fail(path, 'Cada límite es un objeto { key, name, unit }');
      const key = typeof item.key === 'string' ? item.key.trim() : '';
      if (!SIMPLE_KEY.test(key)) return fail(`${path}.key`, 'La clave va en minúsculas con guion bajo (p. ej. max_users)');
      if (limitKeys.has(key)) return fail(`${path}.key`, `El límite "${key}" está repetido`);
      limitKeys.add(key);
      const name = text(item.name, `${path}.name`, 'El nombre', { max: 120 });
      let unit = null;
      if (item.unit !== undefined && item.unit !== null) unit = text(item.unit, `${path}.unit`, 'La unidad', { min: 0, max: 40 }) || null;
      limits.push({ key, name, unit });
    });
  }

  // Planes
  const plans = {};
  if (!isObject(raw.plans) || Object.keys(raw.plans).length === 0) fail('plans', 'plans debe declarar al menos un plan');
  else {
    const unknown = Object.keys(raw.plans).filter((p) => !PLAN_CODES.includes(p));
    if (unknown.length) fail('plans', `Planes desconocidos: ${unknown.join(', ')} (se admiten ${PLAN_CODES.join(', ')})`);
    for (const planCode of PLAN_CODES) {
      const plan = raw.plans[planCode];
      if (plan === undefined) continue;
      const path = `plans.${planCode}`;
      if (!isObject(plan)) {
        fail(path, 'Cada plan es un objeto { name, features, limits }');
        continue;
      }
      const name = text(plan.name, `${path}.name`, 'El nombre del plan', { max: 60 });

      let planFeatures = [];
      if (!Array.isArray(plan.features)) fail(`${path}.features`, 'features debe ser una lista de claves o ["*"]');
      else if (plan.features.includes('*')) {
        if (plan.features.length > 1) fail(`${path}.features`, '"*" (todas) va sola en la lista');
        planFeatures = ['*'];
      } else {
        const seen = new Set();
        plan.features.forEach((key, i) => {
          if (typeof key !== 'string' || !featureKeys.has(key)) return fail(`${path}.features[${i}]`, `"${key}" no está en la lista de funcionalidades`);
          if (seen.has(key)) return fail(`${path}.features[${i}]`, `"${key}" está repetida`);
          seen.add(key);
          planFeatures.push(key);
        });
      }

      const planLimits = {};
      const rawPlanLimits = plan.limits ?? {};
      if (!isObject(rawPlanLimits)) fail(`${path}.limits`, 'limits debe ser un objeto { clave: número | null }');
      else {
        for (const key of Object.keys(rawPlanLimits)) {
          if (!limitKeys.has(key)) fail(`${path}.limits.${key}`, `"${key}" no está en la lista de límites`);
        }
        for (const { key } of limits) {
          if (!(key in rawPlanLimits)) {
            fail(`${path}.limits.${key}`, `Falta el valor de "${key}" (usa null para ilimitado)`);
            continue;
          }
          const value = rawPlanLimits[key];
          if (value !== null && (!Number.isInteger(value) || value < 0 || value > 1e9)) {
            fail(`${path}.limits.${key}`, 'El límite es un entero de 0 en adelante, o null (ilimitado)');
            continue;
          }
          planLimits[key] = value;
        }
      }
      plans[planCode] = { name, features: planFeatures, limits: planLimits };
    }
  }

  // Métricas de uso (conteos que llegarán en el heartbeat)
  const usageMetrics = [];
  const rawMetrics = raw.usageMetrics ?? [];
  if (!Array.isArray(rawMetrics) || rawMetrics.length > MANIFEST_LIMITS.maxUsageMetrics) {
    fail('usageMetrics', `usageMetrics debe ser una lista de máximo ${MANIFEST_LIMITS.maxUsageMetrics} claves`);
  } else {
    rawMetrics.forEach((key, i) => {
      if (typeof key !== 'string' || !SIMPLE_KEY.test(key)) return fail(`usageMetrics[${i}]`, 'Clave en minúsculas con guion bajo (p. ej. documents_month)');
      if (usageMetrics.includes(key)) return fail(`usageMetrics[${i}]`, `"${key}" está repetida`);
      usageMetrics.push(key);
    });
  }

  if (errors.length > 0) throw AppError.validation(errors, 'El manifiesto no es válido');

  const manifest = { manifestVersion: MANIFEST_VERSION, productCode: code, productName, productVersion, trialDays, features, limits, plans, usageMetrics };
  return { manifest, hash: hashOf(manifest) };
}

/**
 * Funcionalidades y límites reales de un plan según un manifiesto normalizado.
 * Devuelve null si el manifiesto no declara ese plan.
 */
function resolvePlan(manifest, planCode) {
  const plan = manifest?.plans?.[planCode];
  if (!plan) return null;
  const features = plan.features.includes('*') ? manifest.features.map((f) => f.key) : [...plan.features];
  return { code: planCode, name: plan.name, features, limits: { ...plan.limits } };
}

/** Planes del manifiesto con nombres legibles (para las pantallas). */
function describePlans(manifest) {
  if (!manifest) return [];
  const featureNames = new Map(manifest.features.map((f) => [f.key, f.name]));
  return PLAN_CODES.filter((code) => manifest.plans[code]).map((code) => {
    const resolved = resolvePlan(manifest, code);
    return {
      code,
      name: resolved.name,
      allFeatures: manifest.plans[code].features.includes('*'),
      features: resolved.features.map((key) => ({ key, name: featureNames.get(key) })),
      limits: manifest.limits.map((limit) => ({ ...limit, value: resolved.limits[limit.key] ?? null })),
    };
  });
}

/* ------------------------------ almacenamiento ------------------------------ */

function summarize(row, currentManifestId) {
  const content = row.content;
  return {
    id: row.id,
    productVersion: row.productVersion,
    manifestVersion: row.manifestVersion,
    hash: row.hash,
    trialDays: row.trialDays,
    source: row.source,
    uploadedBy: row.uploadedBy ? { id: row.uploadedBy.id, fullName: row.uploadedBy.fullName } : null,
    receivedAt: row.receivedAt,
    isCurrent: row.id === currentManifestId,
    planCodes: PLAN_CODES.filter((code) => content.plans[code]),
    featureCount: content.features.length,
    limitCount: content.limits.length,
  };
}

const uploaderInclude = { model: User, as: 'uploadedBy', attributes: ['id', 'fullName'] };
const findProduct = (companyId, productId, options = {}) => findInCompany(Product, companyId, productId, { notFoundMessage: 'Producto no encontrado', ...options });

/** Historial de manifiestos de un producto (más reciente primero). */
async function list(companyId, productId, filters) {
  const product = await findProduct(companyId, productId);
  const { page, limit, offset } = getPagination(filters);
  const { rows, count } = await ProductManifest.findAndCountAll({
    where: { companyId, productId: product.id },
    include: [uploaderInclude],
    order: [['receivedAt', 'DESC']],
    limit,
    offset,
  });
  return { rows: rows.map((row) => summarize(row, product.currentManifestId)), meta: buildPaginationMeta({ total: count, page, limit }) };
}

/** Un manifiesto completo, con sus planes resueltos. */
async function getById(companyId, productId, manifestId) {
  const product = await findProduct(companyId, productId);
  const row = await ProductManifest.findOne({ where: { companyId, productId: product.id, id: manifestId }, include: [uploaderInclude] });
  if (!row) throw AppError.notFound('Manifiesto no encontrado');
  return { ...summarize(row, product.currentManifestId), content: row.content, plans: describePlans(row.content) };
}

/**
 * Recibe un manifiesto para un producto.
 * options: { source: 'upload' | 'installation', actor, canBecomeCurrent = true }
 * Respuesta: { accepted, manifestHash, manifestId, productVersion, isNew, isCurrent }
 */
async function receive(companyId, productId, raw, { source, actor, canBecomeCurrent = true }) {
  return sequelize.transaction(async (transaction) => {
    const product = await findProduct(companyId, productId, { transaction, lock: transaction.LOCK.UPDATE });
    const { manifest, hash } = validateManifest(raw, { productCode: product.code });

    const existing = await ProductManifest.findOne({ where: { productId: product.id, hash }, transaction });
    if (existing) {
      return {
        accepted: true,
        manifestHash: hash,
        manifestId: existing.id,
        productVersion: existing.productVersion,
        isNew: false,
        isCurrent: existing.id === product.currentManifestId,
      };
    }

    const row = await ProductManifest.create(
      {
        companyId,
        productId: product.id,
        manifestVersion: manifest.manifestVersion,
        productVersion: manifest.productVersion,
        hash,
        trialDays: manifest.trialDays,
        content: manifest,
        source,
        uploadedByUserId: source === 'upload' ? (actor?.userId ?? null) : null,
        receivedAt: new Date(),
      },
      { transaction }
    );
    const previous = product.currentManifestId;
    const becomesCurrent = canBecomeCurrent || !previous;
    if (becomesCurrent) await product.update({ currentManifestId: row.id }, { transaction });
    await audit.record(
      {
        ...actor,
        action: 'product_manifest.received',
        entityType: 'product',
        entityId: product.id,
        oldValues: becomesCurrent ? { currentManifestId: previous } : undefined,
        newValues: {
          ...(becomesCurrent ? { currentManifestId: row.id } : { manifestId: row.id, isCurrent: false }),
          productVersion: manifest.productVersion,
          hash,
          source,
          plans: Object.keys(manifest.plans),
          features: manifest.features.length,
        },
      },
      transaction
    );
    return { accepted: true, manifestHash: hash, manifestId: row.id, productVersion: row.productVersion, isNew: true, isCurrent: becomesCurrent };
  });
}

module.exports = { validateManifest, resolvePlan, describePlans, canonicalJson, list, getById, receive };
