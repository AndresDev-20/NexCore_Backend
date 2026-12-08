'use strict';

/** Valores permitidos del módulo Infraestructura (Fase 15). */

const SERVER_KINDS = ['vps', 'dedicated', 'shared_hosting', 'cloud', 'other'];

/** active ↔ suspended; cancelled = ya no se usa (se conserva con su historia). */
const SERVER_STATUSES = ['active', 'suspended', 'cancelled'];

/** Periodicidad del precio contratado y cuántos meses cubre (para llevarlo a valor mensual). */
const BILLING_CYCLES = ['monthly', 'quarterly', 'semiannual', 'annual', 'other'];
const BILLING_CYCLE_MONTHS = { monthly: 1, quarterly: 3, semiannual: 6, annual: 12 };

/** Precios contratados: solo con infrastructure.financial. */
const INFRA_FINANCIAL_FIELDS = ['contractPrice', 'currencyCode', 'billingCycle'];

/** Dominios: transferido o cancelado ⇔ con fecha de fin. "Vencido" se calcula. */
const DOMAIN_STATUSES = ['active', 'transferred', 'cancelled'];

const SERVICE_TYPES = ['ssl_certificate', 'database', 'storage', 'backup', 'api', 'email', 'saas', 'hosting', 'monitoring', 'other'];
const SERVICE_STATUSES = ['active', 'suspended', 'cancelled'];

module.exports = {
  SERVER_KINDS,
  SERVER_STATUSES,
  BILLING_CYCLES,
  BILLING_CYCLE_MONTHS,
  INFRA_FINANCIAL_FIELDS,
  DOMAIN_STATUSES,
  SERVICE_TYPES,
  SERVICE_STATUSES,
};
