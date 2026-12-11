'use strict';

/** Validaciones de NexCoffe (Fase 34): lotes, inversiones y plan de labores. */
const { body, query } = require('express-validator');
const { paginationRules, uuidParam } = require('./common.validator');
const {
  LOT_STATUSES,
  ACTIVITY_TYPES,
  UNITS,
  FUNDING_SOURCES,
  INTERVAL_UNITS,
  MIN_FIRST_HARVEST_MONTHS,
  MAX_FIRST_HARVEST_MONTHS,
  WEIGHING_SLOTS,
  PAYROLL_FUNDING_SOURCES,
  SALE_UNITS,
  SALE_DESTINATIONS,
} = require('../constants/coffee');

const toText = (value) => (typeof value === 'number' ? String(value) : value);
const optional = (chain) => chain.optional({ values: 'null' });
const text = (chain, label, min, max) =>
  chain.isString().withMessage(`${label} debe ser texto`).bail().trim().isLength({ min, max }).withMessage(min ? `${label} debe tener entre ${min} y ${max} caracteres` : `${label} admite máximo ${max} caracteres`);
const date = (chain, label) => chain.isISO8601({ strict: true }).withMessage(`${label} debe tener el formato AAAA-MM-DD`).bail().customSanitizer((v) => String(v).slice(0, 10));
const dateQuery = (field) => date(query(field).optional(), field);
const oneOf = (chain, values, label) => chain.isIn(values).withMessage(`${label} debe ser uno de: ${values.join(', ')}`);

const moneyRule = (chain, label) =>
  chain
    .customSanitizer(toText)
    .isString()
    .withMessage(`${label} debe ser un número`)
    .bail()
    .trim()
    .matches(/^\d{1,16}(\.\d{1,2})?$/)
    .withMessage(`${label} debe ser un número positivo con máximo 2 decimales (use punto decimal)`)
    .bail()
    .custom((value) => /[1-9]/.test(value))
    .withMessage(`${label} debe ser mayor que cero`);

const positiveDecimal = (chain, label, integer, scale) =>
  chain
    .customSanitizer(toText)
    .isString()
    .withMessage(`${label} debe ser un número`)
    .bail()
    .trim()
    .matches(new RegExp(`^\\d{1,${integer}}(\\.\\d{1,${scale}})?$`))
    .withMessage(`${label} debe ser un número positivo con máximo ${scale} decimales (use punto decimal)`)
    .bail()
    .custom((value) => /[1-9]/.test(value))
    .withMessage(`${label} debe ser mayor que cero`);

const lotFilter = (chain) => chain.custom((v) => v === 'farm' || /^[0-9a-f-]{36}$/i.test(v)).withMessage('lotId debe ser un lote o «farm» (toda la finca)');

/* --------------------------------- lotes --------------------------------- */

const lotFields = (required) => {
  const maybe = (chain) => (required ? chain : chain.optional());
  return [
    text(maybe(body('name')), 'El nombre', 2, 120),
    text(maybe(body('variety')), 'La variedad', 2, 80),
    maybe(body('trees')).isInt({ min: 1, max: 10_000_000 }).withMessage('Los árboles deben ser un entero entre 1 y 10.000.000').toInt(),
    date(maybe(body('plantedOn')), 'La fecha de siembra'),
    body('firstHarvestMonths')
      .optional()
      .isInt({ min: MIN_FIRST_HARVEST_MONTHS, max: MAX_FIRST_HARVEST_MONTHS })
      .withMessage(`Los meses a la primera cosecha deben estar entre ${MIN_FIRST_HARVEST_MONTHS} y ${MAX_FIRST_HARVEST_MONTHS}`)
      .toInt(),
    text(optional(body('location')), 'La ubicación', 0, 200),
    positiveDecimal(optional(body('areaHectares')), 'El área', 6, 4),
    text(optional(body('notes')), 'Las notas', 0, 1000),
  ];
};

const lotListRules = [
  oneOf(query('status').optional(), LOT_STATUSES, 'El estado'),
  query('includeRetired').optional().isBoolean().toBoolean(),
  query('search').optional().isString().bail().trim().isLength({ max: 100 }).withMessage('La búsqueda admite máximo 100 caracteres'),
];
const lotCreateRules = lotFields(true);
const lotUpdateRules = [uuidParam('id'), ...lotFields(false), oneOf(body('status').optional(), LOT_STATUSES, 'El estado')];

/* ------------------------------ inversiones ------------------------------ */

const descriptiveFields = (required) => {
  const maybe = (chain) => (required ? chain : chain.optional());
  return [
    body('lotId').optional({ values: 'null' }).isUUID().withMessage('Elige un lote válido o deja «toda la finca»'),
    oneOf(maybe(body('activityType')), ACTIVITY_TYPES, 'La labor'),
    text(maybe(body('description')), 'La descripción', 2, 300),
    text(optional(body('product')), 'El producto', 0, 150),
    positiveDecimal(optional(body('quantity')), 'La cantidad', 10, 3),
    oneOf(optional(body('unit')), UNITS, 'La unidad'),
    text(optional(body('fundingNote')), 'El detalle del origen', 0, 200),
    text(optional(body('notes')), 'Las notas', 0, 1000),
  ];
};

const investmentListRules = [
  ...paginationRules,
  lotFilter(query('lotId').optional()),
  oneOf(query('activityType').optional(), ACTIVITY_TYPES, 'La labor'),
  oneOf(query('fundingSource').optional(), FUNDING_SOURCES, 'El origen'),
  query('accountId').optional().isUUID().withMessage('accountId no es un identificador válido'),
  oneOf(query('status').optional(), ['confirmed', 'void'], 'El estado'),
  query('order').optional().isIn(['asc', 'desc']),
  query('includeReversals').optional().isBoolean().toBoolean(),
  query('search').optional().isString().bail().trim().isLength({ max: 100 }).withMessage('La búsqueda admite máximo 100 caracteres'),
  dateQuery('dateFrom'),
  dateQuery('dateTo'),
];

const investmentCreateRules = [
  ...descriptiveFields(true),
  date(body('investmentDate').optional(), 'La fecha'),
  oneOf(body('fundingSource'), FUNDING_SOURCES, 'El origen del dinero'),
  body('financialAccountId').optional({ values: 'null' }).isUUID().withMessage('Elige una cuenta válida'),
  body('currencyCode').optional({ values: 'null' }).isString().bail().trim().toUpperCase().matches(/^[A-Z]{3}$/).withMessage('La moneda debe ser un código de 3 letras'),
  moneyRule(body('amount'), 'El monto'),
  body('exchangeRate')
    .optional({ values: 'null' })
    .customSanitizer(toText)
    .isString()
    .bail()
    .trim()
    .matches(/^\d{1,12}(\.\d{1,6})?$/)
    .withMessage('La tasa debe ser un número positivo con máximo 6 decimales'),
];

const investmentUpdateRules = [uuidParam('id'), ...descriptiveFields(false)];

const voidRules = [
  uuidParam('id'),
  text(body('reason'), 'El motivo', 5, 500),
];

/* ---------------------------- plan de labores ---------------------------- */

const planFields = (required) => {
  const maybe = (chain) => (required ? chain : chain.optional());
  return [
    body('lotId').optional({ values: 'null' }).isUUID().withMessage('Elige un lote válido o deja «toda la finca»'),
    oneOf(maybe(body('activityType')), ACTIVITY_TYPES, 'La labor'),
    maybe(body('intervalValue')).isInt({ min: 1, max: 104 }).withMessage('La frecuencia debe ser un entero entre 1 y 104').toInt(),
    oneOf(maybe(body('intervalUnit')), INTERVAL_UNITS, 'La unidad de la frecuencia'),
    date(body('startOn').optional(), 'La fecha de inicio'),
    text(optional(body('notes')), 'Las notas', 0, 500),
  ];
};

const planListRules = [lotFilter(query('lotId').optional()), query('includeInactive').optional().isBoolean().toBoolean()];
const planCreateRules = planFields(true);
const planUpdateRules = [uuidParam('id'), ...planFields(false), body('isActive').optional().isBoolean().withMessage('isActive debe ser true o false').toBoolean()];

/* ------------------- Fase 35: recolectores y pesajes ------------------- */

const search = query('search').optional().isString().bail().trim().isLength({ max: 100 }).withMessage('La búsqueda admite máximo 100 caracteres');
const dateRange = [dateQuery('dateFrom'), dateQuery('dateTo')];

const pickerFields = (required) => {
  const maybe = (chain) => (required ? chain : chain.optional());
  return [
    text(maybe(body('name')), 'El nombre', 2, 120),
    text(optional(body('documentNumber')), 'La cédula', 0, 30),
    text(optional(body('phone')), 'El teléfono', 0, 30),
    text(optional(body('notes')), 'Las notas', 0, 500),
  ];
};
const pickerListRules = [search, query('includeInactive').optional().isBoolean().toBoolean()];
const pickerCreateRules = pickerFields(true);
const pickerUpdateRules = [uuidParam('id'), ...pickerFields(false), body('isActive').optional().isBoolean().withMessage('isActive debe ser true o false').toBoolean()];

const priceCreateRules = [date(body('effectiveFrom').optional(), 'La fecha desde'), moneyRule(body('pricePerKg'), 'El precio por kilo'), text(optional(body('notes')), 'Las notas', 0, 300)];

const weighingFields = (required) => {
  const maybe = (chain) => (required ? chain : chain.optional());
  return [
    maybe(body('pickerId')).isUUID().withMessage('Elige el recolector'),
    body('lotId').optional({ values: 'null' }).isUUID().withMessage('Elige un lote válido o deja «toda la finca»'),
    date(body('weighDate').optional(), 'La fecha'),
    oneOf(body('slot').optional(), WEIGHING_SLOTS, 'El momento'),
    positiveDecimal(maybe(body('kilos')), 'Los kilos', 6, 2),
    moneyRule(optional(body('pricePerKg')), 'El precio por kilo'),
    text(optional(body('notes')), 'Las notas', 0, 300),
  ];
};
const weighingListRules = [
  dateQuery('date'),
  ...dateRange,
  query('pickerId').optional().isUUID().withMessage('pickerId debe ser un recolector'),
  lotFilter(query('lotId').optional()),
  query('paid').optional().isBoolean().toBoolean(),
];
const weighingCreateRules = weighingFields(true);
const weighingUpdateRules = [uuidParam('id'), ...weighingFields(false)];
const weekRules = [dateQuery('weekStart')];

/* ------------------------- Fase 35: planillas ------------------------- */

const payrollListRules = [
  ...paginationRules,
  ...dateRange,
  oneOf(query('status').optional(), ['confirmed', 'void'], 'El estado'),
  oneOf(query('fundingSource').optional(), PAYROLL_FUNDING_SOURCES, 'El origen'),
  query('accountId').optional().isUUID().withMessage('accountId debe ser una cuenta'),
  query('includeReversals').optional().isBoolean().toBoolean(),
];
const payrollCreateRules = [
  date(body('weekStart'), 'La semana'),
  body('pickerIds').optional().isArray({ min: 1, max: 500 }).withMessage('pickerIds debe ser una lista de recolectores'),
  body('pickerIds.*').isUUID().withMessage('Cada recolector debe ser válido'),
  date(body('payDate').optional(), 'La fecha de pago'),
  oneOf(body('fundingSource'), PAYROLL_FUNDING_SOURCES, 'El origen de la plata'),
  body('financialAccountId').optional({ values: 'null' }).isUUID().withMessage('Elige una cuenta válida'),
  text(optional(body('fundingNote')), 'El detalle del origen', 0, 200),
  text(optional(body('notes')), 'Las notas', 0, 1000),
];
const payrollUpdateRules = [uuidParam('id'), text(optional(body('fundingNote')), 'El detalle del origen', 0, 200), text(optional(body('notes')), 'Las notas', 0, 1000)];

/* --------------------- Fase 35: bodega y ventas --------------------- */

const batchFields = (required) => {
  const maybe = (chain) => (required ? chain : chain.optional());
  return [
    date(body('producedOn').optional(), 'La fecha'),
    positiveDecimal(maybe(body('kilos')), 'Los kilos secos', 8, 2),
    positiveDecimal(optional(body('cherryKilos')), 'Los kilos de cereza', 8, 2),
    body('lotId').optional({ values: 'null' }).isUUID().withMessage('Elige un lote válido o deja «toda la finca»'),
    text(optional(body('notes')), 'Las notas', 0, 500),
  ];
};
const batchListRules = [...dateRange, query('lotId').optional().isUUID().withMessage('lotId debe ser un lote')];
const batchCreateRules = batchFields(true);
const batchUpdateRules = [uuidParam('id'), ...batchFields(false)];

const saleListRules = [
  ...paginationRules,
  ...dateRange,
  search,
  oneOf(query('status').optional(), ['confirmed', 'void'], 'El estado'),
  oneOf(query('destination').optional(), SALE_DESTINATIONS, 'El destino'),
  query('accountId').optional().isUUID().withMessage('accountId debe ser una cuenta'),
  query('includeReversals').optional().isBoolean().toBoolean(),
];
const saleCreateRules = [
  date(body('saleDate').optional(), 'La fecha'),
  text(body('buyer'), 'El comprador', 2, 150),
  positiveDecimal(body('quantity'), 'La cantidad', 8, 2),
  oneOf(body('quantityUnit'), SALE_UNITS, 'La unidad de la cantidad'),
  oneOf(body('priceUnit').optional(), SALE_UNITS, 'La unidad del precio'),
  moneyRule(body('unitPrice'), 'El precio'),
  body('deductions')
    .optional({ values: 'null' })
    .customSanitizer(toText)
    .isString()
    .bail()
    .trim()
    .matches(/^\d{1,16}(\.\d{1,2})?$/)
    .withMessage('Los descuentos deben ser un número con máximo 2 decimales (use punto decimal)'),
  text(optional(body('deductionNote')), 'El motivo del descuento', 0, 200),
  oneOf(body('destination'), SALE_DESTINATIONS, 'A dónde entra la plata'),
  body('financialAccountId').optional({ values: 'null' }).isUUID().withMessage('Elige una cuenta válida'),
  text(optional(body('destinationNote')), 'El detalle del destino', 0, 200),
  text(optional(body('notes')), 'Las notas', 0, 1000),
];
const saleUpdateRules = [
  uuidParam('id'),
  text(body('buyer').optional(), 'El comprador', 2, 150),
  text(optional(body('deductionNote')), 'El motivo del descuento', 0, 200),
  text(optional(body('destinationNote')), 'El detalle del destino', 0, 200),
  text(optional(body('notes')), 'Las notas', 0, 1000),
];

module.exports = {
  idRules: [uuidParam('id')],
  lotListRules,
  lotCreateRules,
  lotUpdateRules,
  investmentListRules,
  investmentCreateRules,
  investmentUpdateRules,
  voidRules,
  planListRules,
  planCreateRules,
  planUpdateRules,
  pickerListRules,
  pickerCreateRules,
  pickerUpdateRules,
  priceCreateRules,
  weighingListRules,
  weighingCreateRules,
  weighingUpdateRules,
  weekRules,
  payrollListRules,
  payrollCreateRules,
  payrollUpdateRules,
  batchListRules,
  batchCreateRules,
  batchUpdateRules,
  saleListRules,
  saleCreateRules,
  saleUpdateRules,
};
