'use strict';

/**
 * Instalaciones de los productos (Fase 23, tarea 23.2).
 *
 * Reglas:
 * - Una instalación es un despliegue de un producto ACTIVO: nombre único por
 *   producto, URL base (https en producción; http solo en staging o
 *   desarrollo), un cliente (single) o varios (multi), ambiente y servidor
 *   opcional.
 * - Single-tenant: nace con su tenant `default`, que toma el cliente de la
 *   instalación (opcional; cambiarlo cambia el del tenant). Multi-tenant: no
 *   tiene cliente propio; sus tenants aparecen con el heartbeat.
 * - Al crearla o rotar el secreto, las credenciales se muestran una sola vez.
 * - Revocar es final: sus credenciales dejan de servir de inmediato. Una
 *   revocada solo cambia sus notas. Nada se borra.
 * - Las credenciales nunca van a la auditoría (solo los últimos 4 caracteres).
 */
const { Op, UniqueConstraintError } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, Client, Product, ProductInstallation, ProductManifest, ProductTenant, Server } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { INSTALLATION_OFFLINE_AFTER_MINUTES, SINGLE_TENANT_REF } = require('../constants/products');
const credentials = require('./installation-credentials.service');
const signing = require('./license-signing.service');
const audit = require('./audit.service');
const { invalid } = require('./finance-document.helpers');

const FIELDS = ['productId', 'name', 'baseUrl', 'tenancy', 'environment', 'serverId', 'clientId', 'status', 'revokedReason', 'notes'];
const EDITABLE = ['name', 'baseUrl', 'environment', 'serverId', 'clientId', 'notes'];
const NOT_FOUND = 'Instalación no encontrada';
/** Ruta del webhook en cada producto (contrato, sección 6). */
const WEBHOOK_PATH = '/api/nexcore/webhook';

/* ------------------------------ formato ------------------------------ */

/** Estado de conexión según el último heartbeat. */
function connectionOf(installation, now = new Date()) {
  if (installation.status === 'revoked') return 'revoked';
  if (!installation.lastHeartbeatAt) return 'never';
  return now - installation.lastHeartbeatAt <= INSTALLATION_OFFLINE_AFTER_MINUTES * 60 * 1000 ? 'online' : 'offline';
}

function serializeTenant(tenant) {
  return {
    id: tenant.id,
    tenantRef: tenant.tenantRef,
    client: tenant.client ? { id: tenant.client.id, name: tenant.client.name } : null,
    firstSeenAt: tenant.firstSeenAt,
    lastSeenAt: tenant.lastSeenAt,
    usage: tenant.usage ?? null,
    usageReportedAt: tenant.usageReportedAt,
  };
}

function serialize(installation, extra = {}) {
  const product = installation.product;
  return {
    id: installation.id,
    product: product ? { id: product.id, code: product.code, name: product.name, status: product.status } : null,
    name: installation.name,
    baseUrl: installation.baseUrl,
    webhookUrl: `${installation.baseUrl}${WEBHOOK_PATH}`,
    tenancy: installation.tenancy,
    environment: installation.environment,
    server: installation.server ? { id: installation.server.id, name: installation.server.name } : null,
    client: installation.client ? { id: installation.client.id, name: installation.client.name } : null,
    status: installation.status,
    secretHint: installation.secretHint,
    secretRotatedAt: installation.secretRotatedAt,
    connection: {
      state: connectionOf(installation),
      lastSeenAt: installation.lastSeenAt,
      lastHeartbeatAt: installation.lastHeartbeatAt,
      reportedVersion: installation.reportedVersion,
      reportedEnvironment: installation.reportedEnvironment,
      startedAt: installation.startedAt,
    },
    manifest: installation.manifest ? { id: installation.manifest.id, productVersion: installation.manifest.productVersion } : null,
    revokedAt: installation.revokedAt,
    revokedReason: installation.revokedReason,
    notes: installation.notes,
    ...extra,
    createdAt: installation.createdAt,
    updatedAt: installation.updatedAt,
  };
}

const include = [
  { model: Product, as: 'product', attributes: ['id', 'code', 'name', 'status'] },
  { model: Server, as: 'server', attributes: ['id', 'name'] },
  { model: Client, as: 'client', attributes: ['id', 'name'] },
  { model: ProductManifest, as: 'manifest', attributes: ['id', 'productVersion'] },
];

const snapshot = (installation) => Object.fromEntries(FIELDS.map((f) => [f, installation[f] ?? null]));

/** Credenciales para el .env del producto (se muestran una sola vez). */
const credentialsOf = (installation, secret) => ({
  installationId: installation.id,
  installationSecret: secret,
  env: {
    NEXCORE_ENABLED: 'true',
    NEXCORE_INSTALLATION_ID: installation.id,
    NEXCORE_INSTALLATION_SECRET: secret,
    NEXCORE_LICENSE_PUBLIC_KEY: signing.publicKeyInfo().publicKeyPem,
  },
});

/* ------------------------------ reglas ------------------------------ */

/** URL base normalizada (sin barra final). https obligatorio en producción. */
function assertBaseUrl(baseUrl, environment) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw invalid('baseUrl', 'La URL no es válida');
  }
  if (!['https:', 'http:'].includes(url.protocol)) throw invalid('baseUrl', 'La URL debe empezar por https://');
  if (url.protocol === 'http:' && environment === 'production') throw invalid('baseUrl', 'Una instalación de producción usa https://');
  if (url.username || url.password) throw invalid('baseUrl', 'La URL no puede llevar usuario ni contraseña');
  if (url.search || url.hash) throw invalid('baseUrl', 'La URL base no lleva parámetros (?…) ni anclas (#…)');
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}

async function assertRules(companyId, values, changed, transaction) {
  if (changed.has('serverId') && values.serverId) {
    const server = await Server.findOne({ where: tenantWhere(companyId, { id: values.serverId }), transaction });
    if (!server) throw invalid('serverId', 'El servidor no existe en la empresa');
  }
  if (changed.has('clientId') && values.clientId) {
    if (values.tenancy !== 'single') throw invalid('clientId', 'Una instalación multi-cliente no tiene cliente propio: cada tenant se asigna a su cliente');
    const client = await Client.findOne({ where: tenantWhere(companyId, { id: values.clientId }), transaction });
    if (!client) throw invalid('clientId', 'El cliente no existe en la empresa');
    if (client.archivedAt) throw invalid('clientId', 'El cliente está archivado');
  }
}

const duplicateName = () => AppError.conflict('Ya existe una instalación con ese nombre en este producto', [{ field: 'name', message: 'Nombre en uso' }]);

async function reload(installation, transaction) {
  await installation.reload({ include, transaction });
  return serialize(installation);
}

/* ------------------------------ consultas ------------------------------ */

/** Listado. Filtros: productId, clientId, status (por defecto activas; `all` = todas), environment, search. */
async function list(companyId, filters) {
  const { page, limit, offset } = getPagination(filters);
  const where = tenantWhere(companyId);
  if (filters.status && filters.status !== 'all') where.status = filters.status;
  else if (!filters.status) where.status = 'active';
  if (filters.productId) where.productId = filters.productId;
  if (filters.environment) where.environment = filters.environment;
  if (filters.clientId) {
    // Instalaciones del cliente (single) o con algún tenant suyo (multi).
    const tenants = await ProductTenant.findAll({ where: { companyId, clientId: filters.clientId }, attributes: ['installationId'], raw: true });
    where[Op.or] = [{ clientId: filters.clientId }, { id: tenants.map((t) => t.installationId) }];
  }
  if (filters.search) where.name = { [Op.like]: `%${filters.search}%` };

  const { rows, count } = await ProductInstallation.findAndCountAll({ where, include, order: [['name', 'ASC']], limit, offset, distinct: true });
  const counts = rows.length
    ? await ProductTenant.findAll({
        where: { installationId: rows.map((r) => r.id) },
        attributes: ['installationId', [sequelize.fn('COUNT', sequelize.col('id')), 'total']],
        group: ['installationId'],
        raw: true,
      })
    : [];
  const tenantCount = new Map(counts.map((c) => [c.installationId, Number(c.total)]));
  return { rows: rows.map((r) => serialize(r, { tenantCount: tenantCount.get(r.id) ?? 0 })), meta: buildPaginationMeta({ total: count, page, limit }) };
}

/** Detalle con sus tenants (cliente asignado y último uso reportado). */
async function getById(companyId, id) {
  const installation = await findInCompany(ProductInstallation, companyId, id, { include, notFoundMessage: NOT_FOUND });
  const tenants = await ProductTenant.findAll({
    where: { installationId: installation.id },
    include: [{ model: Client, as: 'client', attributes: ['id', 'name'] }],
    order: [['tenantRef', 'ASC']],
  });
  return serialize(installation, { tenantCount: tenants.length, tenants: tenants.map(serializeTenant) });
}

/* ------------------------------ cambios ------------------------------ */

/** Crea la instalación y devuelve { installation, credentials } (el secreto se muestra una sola vez). */
async function create(companyId, data, actor) {
  try {
    const { id, secret } = await sequelize.transaction(async (transaction) => {
      const product = await findInCompany(Product, companyId, data.productId, { transaction, lock: transaction.LOCK.UPDATE, notFoundMessage: 'Producto no encontrado' });
      if (product.status === 'retired') throw AppError.conflict('El producto está retirado: no admite instalaciones nuevas');
      const values = {
        productId: product.id,
        name: data.name,
        baseUrl: assertBaseUrl(data.baseUrl, data.environment),
        tenancy: data.tenancy,
        environment: data.environment,
        serverId: data.serverId ?? null,
        clientId: data.clientId ?? null,
        notes: data.notes ?? null,
      };
      await assertRules(companyId, values, new Set(Object.keys(values)), transaction);
      const taken = await ProductInstallation.findOne({ where: { productId: product.id, name: values.name }, transaction });
      if (taken) throw duplicateName();

      const secret = credentials.generateSecret();
      const installation = await ProductInstallation.create({ companyId, ...values, status: 'active', ...credentials.sealSecret(secret) }, { transaction });
      if (installation.tenancy === 'single') {
        await ProductTenant.create({ companyId, installationId: installation.id, tenantRef: SINGLE_TENANT_REF, clientId: installation.clientId }, { transaction });
      }
      await audit.record(
        {
          ...actor,
          action: 'product_installation.created',
          entityType: 'product_installation',
          entityId: installation.id,
          newValues: { ...snapshot(installation), secretHint: installation.secretHint },
        },
        transaction
      );
      return { id: installation.id, secret };
    });
    const installation = await getById(companyId, id);
    return { installation, credentials: credentialsOf(installation, secret) };
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw duplicateName();
    throw error;
  }
}

/** data: { name?, baseUrl?, environment?, serverId?, clientId?, notes? } (el tipo single/multi no cambia). */
async function update(companyId, id, data, actor) {
  try {
    await sequelize.transaction(async (transaction) => {
      const installation = await findInCompany(ProductInstallation, companyId, id, { transaction, lock: transaction.LOCK.UPDATE, notFoundMessage: NOT_FOUND });
      const before = snapshot(installation);
      const requested = Object.fromEntries(EDITABLE.filter((f) => data[f] !== undefined).map((f) => [f, data[f] ?? null]));
      if (installation.status === 'revoked') {
        const blocked = Object.keys(requested).find((f) => f !== 'notes' && requested[f] !== before[f]);
        if (blocked) throw AppError.conflict('La instalación está revocada: solo se pueden cambiar sus notas', [{ field: blocked, message: 'No editable' }]);
      }
      const merged = { ...before, ...requested };
      if ('baseUrl' in requested || 'environment' in requested) {
        if (!merged.baseUrl) throw invalid('baseUrl', 'La URL base es obligatoria');
        merged.baseUrl = assertBaseUrl(merged.baseUrl, merged.environment);
        if ('baseUrl' in requested) requested.baseUrl = merged.baseUrl;
      }
      const changes = Object.fromEntries(Object.entries(requested).filter(([f, value]) => value !== before[f]));
      await assertRules(companyId, merged, new Set(Object.keys(changes)), transaction);
      if ('name' in changes) {
        const taken = await ProductInstallation.findOne({ where: { productId: installation.productId, name: changes.name, id: { [Op.ne]: installation.id } }, transaction });
        if (taken) throw duplicateName();
      }

      const diff = audit.diffValues(before, { ...before, ...changes }, Object.keys(changes));
      if (!diff) return;
      await installation.update(changes, { transaction });
      if ('clientId' in changes && installation.tenancy === 'single') {
        await ProductTenant.update({ clientId: changes.clientId }, { where: { installationId: installation.id, tenantRef: SINGLE_TENANT_REF }, transaction });
      }
      await audit.record({ ...actor, action: 'product_installation.updated', entityType: 'product_installation', entityId: installation.id, ...diff }, transaction);
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw duplicateName();
    throw error;
  }
  return getById(companyId, id);
}

/** Genera un secreto nuevo (el anterior deja de servir de inmediato). Devuelve { installation, credentials }. */
async function rotateSecret(companyId, id, actor) {
  const secret = credentials.generateSecret();
  await sequelize.transaction(async (transaction) => {
    const installation = await findInCompany(ProductInstallation, companyId, id, { transaction, lock: transaction.LOCK.UPDATE, notFoundMessage: NOT_FOUND });
    if (installation.status === 'revoked') throw AppError.conflict('La instalación está revocada: no se le generan credenciales');
    const previousHint = installation.secretHint;
    await installation.update(credentials.sealSecret(secret), { transaction });
    await audit.record(
      {
        ...actor,
        action: 'product_installation.secret_rotated',
        entityType: 'product_installation',
        entityId: installation.id,
        oldValues: { secretHint: previousHint },
        newValues: { secretHint: installation.secretHint },
      },
      transaction
    );
  });
  const installation = await getById(companyId, id);
  return { installation, credentials: credentialsOf(installation, secret) };
}

/** Revoca la instalación (final). data: { reason } */
async function revoke(companyId, id, { reason }, actor) {
  await sequelize.transaction(async (transaction) => {
    const installation = await findInCompany(ProductInstallation, companyId, id, { transaction, lock: transaction.LOCK.UPDATE, notFoundMessage: NOT_FOUND });
    if (installation.status === 'revoked') throw AppError.conflict('La instalación ya está revocada');
    await installation.update({ status: 'revoked', revokedAt: new Date(), revokedReason: reason }, { transaction });
    await audit.record(
      {
        ...actor,
        action: 'product_installation.revoked',
        entityType: 'product_installation',
        entityId: installation.id,
        oldValues: { status: 'active' },
        newValues: { status: 'revoked', revokedReason: reason },
      },
      transaction
    );
  });
  return getById(companyId, id);
}

module.exports = { list, getById, create, update, rotateSecret, revoke, connectionOf, WEBHOOK_PATH };
