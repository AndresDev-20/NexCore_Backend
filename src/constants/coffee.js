'use strict';

/**
 * NexCoffe (Fase 34): el cultivo de café del dueño. Es una INVERSIÓN suya,
 * no un negocio de Nexoon: lo que se paga desde una cuenta de NexCore baja el
 * saldo y el flujo de caja de Nexoon, pero no es gasto ni cambia su utilidad.
 */

/** Estado del lote: en cultivo, en renovación (zoca, resiembra total) o retirado. */
const LOT_STATUSES = ['active', 'renovating', 'retired'];

/** Variedades sugeridas (se puede escribir otra). */
const VARIETY_SUGGESTIONS = ['Castillo', 'Cenicafé 1', 'Colombia', 'Caturra', 'Tabi', 'Típica', 'Borbón', 'Geisha'];

/** Meses hasta la primera cosecha (configurable por lote). */
const DEFAULT_FIRST_HARVEST_MONTHS = 24;
const MIN_FIRST_HARVEST_MONTHS = 6;
const MAX_FIRST_HARVEST_MONTHS = 60;

/**
 * Etapas por edad (meses desde la siembra) hasta la primera cosecha:
 * levante, primera floración (desde el 75 % del tiempo a cosecha) y producción.
 */
const STAGES = ['growing', 'flowering', 'producing'];
const FLOWERING_SHARE = 0.75;

/**
 * Tipos de labor, inversión o gasto. Fase 35: «food» (alimentación de los
 * recolectores) y «processing» (beneficio y secado) para la cosecha.
 */
const ACTIVITY_TYPES = ['fertilizer', 'foliar', 'pest_control', 'weeding', 'planting', 'labor', 'supplies', 'transport', 'food', 'processing', 'other'];

/** Nombre de cada labor (para el calendario y los textos del servidor). */
const ACTIVITY_LABELS = {
  fertilizer: 'Abono',
  foliar: 'Fertilizante foliar',
  pest_control: 'Fumigación',
  weeding: 'Limpia',
  planting: 'Siembra o resiembra',
  labor: 'Jornales',
  supplies: 'Herramientas e insumos',
  transport: 'Transporte',
  food: 'Alimentación',
  processing: 'Beneficio y secado',
  other: 'Otra labor',
};

/** Unidades de la cantidad aplicada (bulto, kg, g, litro, ml/cc, jornal, unidad). */
const UNITS = ['bag', 'kg', 'g', 'l', 'ml', 'workday', 'unit'];

/**
 * De dónde salió el dinero:
 * - account: una cuenta de NexCore (baja su saldo y el flujo de caja de Nexoon).
 * - historic: dinero de Nexoon gastado antes de usar NexCore (ya está en el
 *   saldo inicial de las cuentas; no se descuenta otra vez).
 * - loan: un préstamo (se anota de quién).
 * - own: dinero propio por fuera de NexCore.
 * - other: otra fuente.
 */
const FUNDING_SOURCES = ['account', 'historic', 'loan', 'own', 'other'];

const INVESTMENT_KINDS = ['investment', 'reversal'];
const INVESTMENT_STATUSES = ['confirmed', 'void'];

/** Plan de labores: cada cuántas semanas o meses toca cada labor. */
const INTERVAL_UNITS = ['week', 'month'];
const MAX_INTERVAL = { week: 104, month: 24 };
/** «Pronto»: la próxima labor cae dentro de estos días. */
const DUE_SOON_DAYS = 15;

const LOT_SEQUENCE = 'coffee_lot';
const LOT_PREFIX = 'LOT-';
const INVESTMENT_SEQUENCE = 'coffee_investment';
const INVESTMENT_PREFIX = 'CAF-';

/* ----- Fase 35: cosecha y ventas ----- */

/** Momento del pesaje: mediodía, final de la tarde u otro. */
const WEIGHING_SLOTS = ['midday', 'evening', 'other'];

/** Pago semanal a los recolectores (planilla): de dónde sale la plata (sin «historic»). */
const PAYROLL_FUNDING_SOURCES = ['account', 'loan', 'own', 'other'];
const PAYROLL_KINDS = ['payroll', 'reversal'];
const PAYROLL_SEQUENCE = 'coffee_payroll';
const PAYROLL_PREFIX = 'PLA-';

/** Café pergamino seco: 1 arroba = 12,5 kg; 1 carga = 10 arrobas = 125 kg. */
const SALE_UNITS = ['kg', 'arroba', 'carga'];
const KILOS_PER_UNIT = { kg: '1', arroba: '12.5', carga: '125' };

/** A dónde entra la plata de una venta: una cuenta de NexCore, efectivo o una cuenta personal, u otro. */
const SALE_DESTINATIONS = ['account', 'cash', 'personal', 'other'];
const SALE_KINDS = ['sale', 'reversal'];
const SALE_SEQUENCE = 'coffee_sale';
const SALE_PREFIX = 'VCF-';

const DRY_BATCH_SEQUENCE = 'coffee_dry_batch';
const DRY_BATCH_PREFIX = 'SEC-';

module.exports = {
  LOT_STATUSES,
  VARIETY_SUGGESTIONS,
  DEFAULT_FIRST_HARVEST_MONTHS,
  MIN_FIRST_HARVEST_MONTHS,
  MAX_FIRST_HARVEST_MONTHS,
  STAGES,
  FLOWERING_SHARE,
  ACTIVITY_TYPES,
  ACTIVITY_LABELS,
  UNITS,
  FUNDING_SOURCES,
  INVESTMENT_KINDS,
  INVESTMENT_STATUSES,
  INTERVAL_UNITS,
  MAX_INTERVAL,
  DUE_SOON_DAYS,
  LOT_SEQUENCE,
  LOT_PREFIX,
  INVESTMENT_SEQUENCE,
  INVESTMENT_PREFIX,
  WEIGHING_SLOTS,
  PAYROLL_FUNDING_SOURCES,
  PAYROLL_KINDS,
  PAYROLL_SEQUENCE,
  PAYROLL_PREFIX,
  SALE_UNITS,
  KILOS_PER_UNIT,
  SALE_DESTINATIONS,
  SALE_KINDS,
  SALE_SEQUENCE,
  SALE_PREFIX,
  DRY_BATCH_SEQUENCE,
  DRY_BATCH_PREFIX,
};
