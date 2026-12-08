'use strict';

/** Valores permitidos del módulo Clientes y CRM (los usan modelos, validadores y servicios). */

const CLIENT_TYPES = ['company', 'person'];

const CLIENT_TAX_ID_TYPES = ['NIT', 'CC', 'CE', 'PASSPORT', 'FOREIGN_TAX_ID', 'OTHER'];

/** prospect → client → inactive. Un cliente no vuelve a ser prospecto. */
const CLIENT_STATUSES = ['prospect', 'client', 'inactive'];

const CLIENT_SOURCES = ['referral', 'website', 'social', 'whatsapp', 'event', 'outbound', 'other'];

/* Oportunidades (embudo comercial) */

const OPPORTUNITY_STAGES = ['new', 'contacted', 'proposal', 'negotiation', 'won', 'lost'];
const OPEN_STAGES = ['new', 'contacted', 'proposal', 'negotiation'];
const CLOSED_STAGES = ['won', 'lost'];

/** Probabilidad sugerida (%) al entrar a cada etapa; en las abiertas se puede ajustar. */
const STAGE_PROBABILITY = { new: 10, contacted: 20, proposal: 50, negotiation: 75, won: 100, lost: 0 };

/* Actividades comerciales (seguimientos) */

const ACTIVITY_TYPES = ['call', 'meeting', 'email', 'whatsapp', 'note'];

/** Estado derivado de las fechas: no se guarda en la base. */
const ACTIVITY_STATUSES = ['pending', 'overdue', 'done'];

module.exports = {
  ACTIVITY_TYPES,
  ACTIVITY_STATUSES,
  CLIENT_TYPES,
  CLIENT_TAX_ID_TYPES,
  CLIENT_STATUSES,
  CLIENT_SOURCES,
  OPPORTUNITY_STAGES,
  OPEN_STAGES,
  CLOSED_STAGES,
  STAGE_PROBABILITY,
};
