'use strict';

/** Validaciones de instalaciones (internas) y de la API de los productos (Fase 23, tarea 23.2). */
const { body, query } = require('express-validator');
const { paginationRules, searchRule, uuidParam } = require('./common.validator');
const {
  INSTALLATION_ENVIRONMENTS,
  INSTALLATION_STATUSES,
  INSTALLATION_TENANCIES,
  MAX_TENANTS_PER_HEARTBEAT,
  TENANT_REF_PATTERN,
} = require('../constants/products');

const emptyToNull = (value) => (value === null || (typeof value === 'string' && value.trim() === '') ? null : value);
const nullable = (field) => body(field).optional().customSanitizer(emptyToNull).if((value) => value !== null);
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const nameRule = (chain) =>
  chain
    .isString()
    .withMessage('El nombre debe ser texto')
    .bail()
    .trim()
    .customSanitizer((value) => value.replace(/\s+/g, ' '))
    .isLength({ min: 2, max: 120 })
    .withMessage('El nombre debe tener entre 2 y 120 caracteres');

const urlRule = (chain) => chain.isString().withMessage('La URL debe ser texto').bail().trim().isLength({ min: 8, max: 300 }).withMessage('La URL admite máximo 300 caracteres');
const environmentRule = (chain) => chain.isIn(INSTALLATION_ENVIRONMENTS).withMessage(`El ambiente debe ser: ${INSTALLATION_ENVIRONMENTS.join(', ')}`);

const common = [
  nullable('serverId').isUUID().withMessage('serverId no es un identificador válido'),
  nullable('clientId').isUUID().withMessage('clientId no es un identificador válido'),
  nullable('notes').isString().bail().trim().isLength({ max: 1000 }).withMessage('Las notas admiten máximo 1000 caracteres'),
];

const listInstallationsRules = [
  ...paginationRules,
  searchRule,
  query('productId').optional().isUUID().withMessage('productId no es un identificador válido'),
  query('clientId').optional().isUUID().withMessage('clientId no es un identificador válido'),
  query('status').optional().isIn([...INSTALLATION_STATUSES, 'all']).withMessage(`El estado debe ser: ${INSTALLATION_STATUSES.join(', ')} o all`),
  query('environment').optional().isIn(INSTALLATION_ENVIRONMENTS).withMessage(`El ambiente debe ser: ${INSTALLATION_ENVIRONMENTS.join(', ')}`),
];

const createInstallationRules = [
  body('productId').isUUID().withMessage('Elige el producto'),
  nameRule(body('name')),
  urlRule(body('baseUrl')),
  body('tenancy').isIn(INSTALLATION_TENANCIES).withMessage('El tipo debe ser: single (un cliente) o multi (varios clientes)'),
  environmentRule(body('environment')),
  ...common,
];

const updateInstallationRules = [uuidParam('id'), nameRule(body('name').optional()), urlRule(body('baseUrl').optional()), environmentRule(body('environment').optional()), ...common];

const idRules = [uuidParam('id')];

const revokeRules = [
  uuidParam('id'),
  body('reason').isString().withMessage('Indica el motivo').bail().trim().isLength({ min: 3, max: 500 }).withMessage('El motivo debe tener entre 3 y 500 caracteres'),
];

const webhooksRules = [
  uuidParam('id'),
  ...paginationRules,
  query('status').optional().isIn(['pending', 'delivered', 'failed']).withMessage('El estado debe ser: pending, delivered o failed'),
];
const retryWebhookRules = [uuidParam('id'), uuidParam('deliveryId')];

/* --------------------------- API de los productos --------------------------- */

const manifestBodyRules = [body().custom(isObject).withMessage('El cuerpo debe ser el manifiesto (objeto JSON)')];

const heartbeatRules = [
  body('productVersion')
    .isString()
    .bail()
    .trim()
    .matches(/^\d{1,6}\.\d{1,6}\.\d{1,6}([-+][0-9A-Za-z.-]{1,30})?$/)
    .withMessage('productVersion debe tener el formato 1.2.3'),
  environmentRule(body('environment')),
  body('startedAt').optional({ values: 'null' }).isISO8601({ strict: true }).withMessage('startedAt debe ser una fecha ISO 8601').bail().toDate(),
  body('tenants').optional().isArray({ max: MAX_TENANTS_PER_HEARTBEAT }).withMessage(`tenants debe ser una lista de máximo ${MAX_TENANTS_PER_HEARTBEAT}`),
  body('tenants.*').custom(isObject).withMessage('Cada tenant es un objeto { tenantRef, usage }'),
  body('tenants.*.tenantRef').isString().bail().matches(TENANT_REF_PATTERN).withMessage('tenantRef: letras, números, punto, guion o guion bajo (máximo 100)'),
  body('tenants.*.usage')
    .optional({ values: 'null' })
    .custom((usage) => {
      if (!isObject(usage)) throw new Error('usage es un objeto { métrica: número }');
      const entries = Object.entries(usage);
      if (entries.length > 50) throw new Error('usage admite máximo 50 métricas');
      for (const [key, value] of entries) {
        if (!/^[a-z][a-z0-9_]{0,59}$/.test(key)) throw new Error(`La métrica "${key}" no es válida`);
        if (!Number.isInteger(value) || value < 0 || value > 1e12) throw new Error(`La métrica "${key}" debe ser un entero de 0 en adelante`);
      }
      return true;
    }),
];

module.exports = {
  listInstallationsRules,
  createInstallationRules,
  updateInstallationRules,
  idRules,
  revokeRules,
  webhooksRules,
  retryWebhookRules,
  manifestBodyRules,
  heartbeatRules,
};
