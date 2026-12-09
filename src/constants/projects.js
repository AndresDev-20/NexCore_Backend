'use strict';

/** Valores permitidos del módulo Proyectos (los usan modelos, validadores y servicios). */

const PROJECT_CATEGORIES = [
  'custom_software', 'business_system', 'automation', 'ai_chatbot', 'integration_api',
  'whatsapp', 'website', 'own_product', 'other',
];

const PROJECT_STATUSES = [
  'idea', 'quotation', 'approved', 'development', 'testing', 'production',
  'maintenance', 'suspended', 'finished', 'cancelled',
];

/** Estados de trabajo activo: un proyecto en ellos no se archiva. */
const ACTIVE_STATUSES = ['approved', 'development', 'testing', 'production', 'maintenance'];

/** Estados cerrados: salir de ellos exige una nota. Un proyecto no se crea cerrado. */
const CLOSED_STATUSES = ['finished', 'cancelled'];

const PROJECT_PRIORITIES = ['low', 'medium', 'high', 'critical'];

/** Entregas (hitos) del proyecto. */
const MILESTONE_STATUSES = ['pending', 'delivered', 'cancelled'];

/** Ambiente donde se publicó una versión. */
const VERSION_ENVIRONMENTS = ['production', 'staging', 'development'];

/** Nombre del consecutivo en company_sequences. */
const PROJECT_SEQUENCE = 'project';

/** Ventas de proyectos (Fase 32): en curso → entregada; cualquiera no final → cancelada. */
const SALE_STATUSES = ['in_progress', 'delivered', 'cancelled'];
const SALE_SEQUENCE = 'project_sale';
const SALE_PREFIX = 'VEN-';
/** Máximo de cuotas en un plan de pagos. */
const MAX_INSTALLMENTS = 60;

module.exports = {
  PROJECT_CATEGORIES,
  PROJECT_STATUSES,
  ACTIVE_STATUSES,
  CLOSED_STATUSES,
  PROJECT_PRIORITIES,
  MILESTONE_STATUSES,
  VERSION_ENVIRONMENTS,
  PROJECT_SEQUENCE,
  SALE_STATUSES,
  SALE_SEQUENCE,
  SALE_PREFIX,
  MAX_INSTALLMENTS,
};
