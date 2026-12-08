'use strict';

/**
 * Valores del módulo Productos y licencias (Fase 23).
 * Contrato con los productos: docs/integrations/LICENSING_CONTRACT.md.
 */

/** Código de producto: minúsculas, empieza por letra (`nexpos`, `nex-cita`). */
const PRODUCT_CODE_PATTERN = /^[a-z][a-z0-9_-]{1,39}$/;

/** active: se vende · retired: retirado (sin licencias ni instalaciones nuevas; nada se borra). */
const PRODUCT_STATUSES = ['active', 'retired'];

/** Planes del contrato v1 (un producto puede declarar menos). */
const PLAN_CODES = ['basic', 'intermediate', 'advanced'];
const PLAN_LABELS = { basic: 'Básico', intermediate: 'Intermedio', advanced: 'Avanzado' };

/** De dónde llegó un manifiesto: subido por un usuario o enviado por una instalación (23.2). */
const MANIFEST_SOURCES = ['upload', 'installation'];

/** Única versión del manifiesto que entiende NexCore por ahora. */
const MANIFEST_VERSION = 1;

/** Topes del manifiesto (protegen la base y la firma de licencias de cuerpos enormes). */
const MANIFEST_LIMITS = {
  maxFeatures: 300,
  maxLimits: 50,
  maxUsageMetrics: 50,
  maxTrialDays: 365,
  maxBytes: 100 * 1024,
};

/** Instalaciones (23.2): un cliente (single) o varios (multi) por despliegue. */
const INSTALLATION_TENANCIES = ['single', 'multi'];
const INSTALLATION_ENVIRONMENTS = ['production', 'staging', 'development'];
/** active → revoked (final: sus credenciales dejan de servir). */
const INSTALLATION_STATUSES = ['active', 'revoked'];
/** tenantRef de las instalaciones single-tenant (contrato, sección 2). */
const SINGLE_TENANT_REF = 'default';
/** tenantRef: letras, números, punto, guion y guion bajo. */
const TENANT_REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
/** Sin heartbeat en este tiempo, la instalación se muestra desconectada (heartbeat cada hora). */
const INSTALLATION_OFFLINE_AFTER_MINUTES = 150;
/** Tope de tenants por heartbeat. */
const MAX_TENANTS_PER_HEARTBEAT = 1000;

/**
 * Licencias (23.3). Estados del contrato v1, sección 7:
 * trial (prueba) · active (al día) · past_due (pago vencido, en gracia) ·
 * suspended (solo lectura en el producto) · cancelled (final).
 */
const LICENSE_STATUSES = ['trial', 'active', 'past_due', 'suspended', 'cancelled'];
/** manual: lo decidió una persona · auto: el proceso de pagos (23.4). */
const LICENSE_STATUS_SOURCES = ['manual', 'auto'];
const LICENSE_EVENTS = ['trial_started', 'activated', 'subscribed', 'plan_changed', 'suspended', 'reactivated', 'cancelled', 'past_due', 'recovered', 'auto_suspended'];

module.exports = {
  LICENSE_STATUSES,
  LICENSE_STATUS_SOURCES,
  LICENSE_EVENTS,
  INSTALLATION_TENANCIES,
  INSTALLATION_ENVIRONMENTS,
  INSTALLATION_STATUSES,
  SINGLE_TENANT_REF,
  TENANT_REF_PATTERN,
  INSTALLATION_OFFLINE_AFTER_MINUTES,
  MAX_TENANTS_PER_HEARTBEAT,
  PRODUCT_CODE_PATTERN,
  PRODUCT_STATUSES,
  PLAN_CODES,
  PLAN_LABELS,
  MANIFEST_SOURCES,
  MANIFEST_VERSION,
  MANIFEST_LIMITS,
};
