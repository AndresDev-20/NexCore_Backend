'use strict';

/** Validaciones de dominios y servicios de infraestructura (Fase 15, tarea 15.2). */
const { body, query } = require('express-validator');
const { paginationRules, searchRule, sortRules, uuidParam } = require('./common.validator');
const { shared } = require('./server.validator');
const { BILLING_CYCLES, DOMAIN_STATUSES, SERVICE_STATUSES, SERVICE_TYPES } = require('../constants/infrastructure');

const { nullable, nullableText, decimal, dateField, noSecrets } = shared;

const uuid = (field) => nullable(field).isUUID().withMessage(`${field} no es un identificador válido`);
const queryUuid = (field) => query(field).optional().isUUID().withMessage(`${field} no es un identificador válido`);
const queryDate = (field) =>
  query(field).optional().isISO8601({ strict: true }).withMessage(`${field} debe tener el formato AAAA-MM-DD`).bail().customSanitizer((v) => String(v).slice(0, 10));
const queryBool = (field) => query(field).optional().isBoolean().withMessage(`${field} debe ser true o false`).toBoolean();

const priceRules = [
  decimal('contractPrice', 'El precio', { max: 16 }),
  nullable('currencyCode').isString().bail().trim().toUpperCase().matches(/^[A-Z]{3}$/).withMessage('La moneda es un código ISO de 3 letras'),
  nullable('billingCycle').isIn(BILLING_CYCLES).withMessage(`La periodicidad debe ser: ${BILLING_CYCLES.join(', ')}`),
];

const common = [
  body('autoRenew').optional().isBoolean({ strict: true }).withMessage('autoRenew debe ser true o false'),
  ...priceRules,
  nullableText('credentialsLocation', 255, 'Dónde están las credenciales'),
  nullableText('notes', 1000, 'Las notas'),
  ...noSecrets,
];

/* ---------------------------- Dominios ---------------------------- */

/** Dominio completo en minúsculas, con al menos un punto: nexoon.co, app.cliente.com.co */
const domainName = (chain) =>
  chain
    .isString()
    .withMessage('El dominio debe ser texto')
    .bail()
    .trim()
    .toLowerCase()
    .matches(/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/)
    .withMessage('El dominio no es válido (p. ej. nexoon.co, sin http:// ni rutas)');

const domainOptional = [
  uuid('registrarVendorId'),
  uuid('projectId'),
  uuid('clientId'),
  uuid('serverId'),
  nullableText('dnsProvider', 100, 'El proveedor DNS'),
  dateField('registeredOn', 'La fecha de registro'),
  dateField('expiresOn', 'La fecha de vencimiento'),
  body('status').optional().isIn(DOMAIN_STATUSES).withMessage(`El estado debe ser: ${DOMAIN_STATUSES.join(', ')}`),
  dateField('endedOn', 'La fecha de fin'),
  ...common,
];

const listDomainsRules = [
  ...paginationRules,
  searchRule,
  ...sortRules(['name', 'expiresOn', 'createdAt']),
  query('status').optional().isIn(DOMAIN_STATUSES).withMessage(`El estado debe ser: ${DOMAIN_STATUSES.join(', ')}`),
  queryUuid('projectId'),
  queryUuid('clientId'),
  queryUuid('serverId'),
  queryUuid('registrarVendorId'),
  queryDate('expiresBefore'),
  queryBool('expired'),
  queryBool('includeEnded'),
];

const createDomainRules = [domainName(body('name')), ...domainOptional];
const updateDomainRules = [uuidParam('id'), domainName(body('name').optional()), ...domainOptional];

/* ---------------------------- Servicios ---------------------------- */

const serviceName = (chain) =>
  chain
    .isString()
    .withMessage('El nombre debe ser texto')
    .bail()
    .trim()
    .customSanitizer((value) => value.replace(/\s+/g, ' '))
    .isLength({ min: 2, max: 120 })
    .withMessage('El nombre debe tener entre 2 y 120 caracteres');

const serviceType = (chain) => chain.isIn(SERVICE_TYPES).withMessage(`El tipo debe ser: ${SERVICE_TYPES.join(', ')}`);

const serviceOptional = [
  uuid('vendorId'),
  uuid('serverId'),
  uuid('domainId'),
  uuid('projectId'),
  nullableText('planName', 100, 'El plan'),
  dateField('startedOn', 'La fecha de inicio'),
  dateField('renewsOn', 'La fecha de renovación'),
  body('status').optional().isIn(SERVICE_STATUSES).withMessage(`El estado debe ser: ${SERVICE_STATUSES.join(', ')}`),
  dateField('cancelledOn', 'La fecha de cancelación'),
  ...common,
];

const listServicesRules = [
  ...paginationRules,
  searchRule,
  ...sortRules(['name', 'renewsOn', 'createdAt']),
  query('status').optional().isIn(SERVICE_STATUSES).withMessage(`El estado debe ser: ${SERVICE_STATUSES.join(', ')}`),
  serviceType(query('type').optional()),
  queryUuid('vendorId'),
  queryUuid('serverId'),
  queryUuid('domainId'),
  queryUuid('projectId'),
  queryDate('renewsBefore'),
  queryBool('includeCancelled'),
];

const createServiceRules = [serviceName(body('name')), serviceType(body('type')), ...serviceOptional];
const updateServiceRules = [uuidParam('id'), serviceName(body('name').optional()), serviceType(body('type').optional()), ...serviceOptional];

/* --------------------------- Renovaciones --------------------------- */

const renewalsRules = [
  query('days').optional().isInt({ min: 0, max: 366 }).withMessage('days debe ser un entero entre 0 y 366').toInt(),
];

module.exports = {
  listDomainsRules,
  createDomainRules,
  updateDomainRules,
  listServicesRules,
  createServiceRules,
  updateServiceRules,
  renewalsRules,
  idRules: [uuidParam('id')],
};
