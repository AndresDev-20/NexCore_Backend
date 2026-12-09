'use strict';

/** Valores permitidos del módulo Contratos (Fase 17). */

const CONTRACT_TYPES = ['development', 'maintenance', 'support', 'subscription', 'hosting', 'other'];

/**
 * draft → active ↔ suspended → ended (terminado, con fecha) · cualquiera no
 * final → cancelled (con fecha y motivo). Terminado y cancelado son finales:
 * una renovación o un acuerdo nuevo es otro contrato.
 */
const CONTRACT_STATUSES = ['draft', 'active', 'suspended', 'ended', 'cancelled'];
const FINAL_CONTRACT_STATUSES = ['ended', 'cancelled'];

/** Transiciones permitidas: estado actual → estados a los que puede pasar. */
const CONTRACT_TRANSITIONS = {
  draft: ['active', 'cancelled'],
  active: ['suspended', 'ended', 'cancelled'],
  suspended: ['active', 'ended', 'cancelled'],
  ended: [],
  cancelled: [],
};

const CONTRACT_SEQUENCE = 'contract';

/** Servicios recurrentes (17.2): periodicidad y cuántos meses cubre cada período. */
const SERVICE_BILLING_CYCLES = ['monthly', 'quarterly', 'semiannual', 'annual', 'biennial'];
/** biennial = cada 2 años (Fase 32: hosting y mantenimiento que se renueva cada 24 meses). */
const SERVICE_CYCLE_MONTHS = { monthly: 1, quarterly: 3, semiannual: 6, annual: 12, biennial: 24 };

/** active ↔ paused (no se cobra mientras está pausado) → ended (final, con fecha). */
const RECURRING_SERVICE_STATUSES = ['active', 'paused', 'ended'];

module.exports = {
  CONTRACT_TYPES,
  CONTRACT_STATUSES,
  FINAL_CONTRACT_STATUSES,
  CONTRACT_TRANSITIONS,
  CONTRACT_SEQUENCE,
  SERVICE_BILLING_CYCLES,
  SERVICE_CYCLE_MONTHS,
  RECURRING_SERVICE_STATUSES,
};
