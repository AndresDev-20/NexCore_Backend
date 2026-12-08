'use strict';

/**
 * API para los productos (Fase 23, tarea 23.2). Contrato v1:
 * docs/integrations/LICENSING_CONTRACT.md, sección 5.
 *
 * - PUT /manifest: el producto envía su manifiesto al arrancar o al cambiar de
 *   versión. Se valida como cualquier manifiesto y queda como el de esa
 *   instalación. Solo los de instalaciones de PRODUCCIÓN cambian el vigente del
 *   producto (salvo que aún no tenga uno).
 * - POST /heartbeat (cada hora): versión, ambiente, arranque y uso por tenant.
 *   Solo conteos: nunca datos personales ni de negocio. En multi-tenant, un
 *   tenant nuevo aparece aquí la primera vez; en single-tenant solo existe
 *   `default`. Del uso se guardan solo las métricas que declara el manifiesto
 *   de la instalación (o todas, si aún no envió manifiesto).
 */
const AppError = require('../utils/AppError');
const { sequelize, ProductInstallation, ProductManifest, ProductTenant } = require('../api/models');
const { SINGLE_TENANT_REF } = require('../constants/products');
const manifests = require('./product-manifest.service');
const installationAlerts = require('./installation-alerts.service');

const invalid = (field, message) => AppError.validation([{ field, location: 'body', message }]);

/** Actor de la auditoría cuando la acción la hace un producto (sin usuario). */
const actorOf = (installation, req) => ({ companyId: installation.companyId, userId: null, ip: req?.ip, userAgent: req?.get?.('user-agent') });

/** PUT /manifest → { accepted, manifestHash } */
async function receiveManifest(installation, raw, req) {
  const result = await manifests.receive(installation.companyId, installation.productId, raw, {
    source: 'installation',
    actor: actorOf(installation, req),
    canBecomeCurrent: installation.environment === 'production',
  });
  await ProductInstallation.update({ manifestId: result.manifestId, reportedVersion: result.productVersion }, { where: { id: installation.id } });
  return { accepted: true, manifestHash: result.manifestHash };
}

/** Métricas permitidas: las del manifiesto de la instalación (null = todas). */
async function allowedMetrics(installation, transaction) {
  if (!installation.manifestId) return null;
  const manifest = await ProductManifest.findByPk(installation.manifestId, { attributes: ['content'], transaction });
  return manifest ? new Set(manifest.content.usageMetrics) : null;
}

/** POST /heartbeat. data: { productVersion, environment, startedAt?, tenants?: [{ tenantRef, usage? }] } */
async function heartbeat(installation, data) {
  const tenants = data.tenants ?? [];
  const refs = tenants.map((t) => t.tenantRef);
  const repeated = refs.find((ref, i) => refs.indexOf(ref) !== i);
  if (repeated) throw invalid('tenants', `El tenant "${repeated}" está repetido`);
  if (installation.tenancy === 'single') {
    const other = refs.find((ref) => ref !== SINGLE_TENANT_REF);
    if (other) throw invalid('tenants', `Esta instalación es de un solo cliente: su único tenant es "${SINGLE_TENANT_REF}" (llegó "${other}")`);
  }

  // El heartbeat anterior (la instalación se cargó al autenticar): para avisar si vuelve tras una caída.
  const previousHeartbeatAt = installation.lastHeartbeatAt;
  await sequelize.transaction(async (transaction) => {
    const now = new Date();
    await ProductInstallation.update(
      {
        lastHeartbeatAt: now,
        lastSeenAt: now,
        reportedVersion: data.productVersion,
        reportedEnvironment: data.environment,
        startedAt: data.startedAt ?? null,
      },
      { where: { id: installation.id }, transaction }
    );
    if (tenants.length === 0) return;

    const metrics = await allowedMetrics(installation, transaction);
    const existing = await ProductTenant.findAll({ where: { installationId: installation.id, tenantRef: refs }, lock: transaction.LOCK.UPDATE, transaction });
    const byRef = new Map(existing.map((t) => [t.tenantRef, t]));
    for (const { tenantRef, usage } of tenants) {
      const values = { lastSeenAt: now };
      if (usage) {
        values.usage = Object.fromEntries(Object.entries(usage).filter(([key]) => !metrics || metrics.has(key)));
        values.usageReportedAt = now;
      }
      const tenant = byRef.get(tenantRef);
      if (tenant) await tenant.update({ ...values, firstSeenAt: tenant.firstSeenAt ?? now }, { transaction });
      else {
        await ProductTenant.create({ companyId: installation.companyId, installationId: installation.id, tenantRef, firstSeenAt: now, ...values }, { transaction });
      }
    }
  });

  // El aviso de reconexión no debe hacer fallar el heartbeat.
  try {
    await installationAlerts.notifyIfRecovered(installation, previousHeartbeatAt);
  } catch (error) {
    console.error('[instalaciones] No se pudo avisar la reconexión:', error.message);
  }
}

module.exports = { receiveManifest, heartbeat };
