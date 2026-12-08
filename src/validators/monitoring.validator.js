'use strict';

/** Validaciones del monitoreo (Fase 29, tarea 29.5). */
const { body, query } = require('express-validator');
const { uuidParam } = require('./common.validator');
const { shared } = require('./server.validator');
const M = require('../constants/monitoring');

const { nullable } = shared;
const uuid = (field) => nullable(field).isUUID().withMessage(`${field} no es un identificador válido`);

/** URL http(s) pública: sin usuario ni contraseña, hasta 500 caracteres. */
const url = (chain) =>
  chain
    .isString()
    .withMessage('La URL debe ser texto')
    .bail()
    .trim()
    .isLength({ max: 500 })
    .withMessage('La URL admite máximo 500 caracteres')
    .bail()
    .custom((value) => {
      let parsed;
      try {
        parsed = new URL(value);
      } catch {
        throw new Error('La URL no es válida (ej.: https://app.cliente.co)');
      }
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('La URL debe empezar por https:// o http://');
      if (parsed.username || parsed.password) throw new Error('La URL no puede llevar usuario ni contraseña');
      return true;
    });

const siteFields = [
  uuid('projectId'),
  uuid('serverId'),
  body('checkIntervalMinutes').optional().isInt().withMessage('El intervalo debe ser un número').bail().toInt().isIn(M.SITE_INTERVALS).withMessage(`El intervalo debe ser: ${M.SITE_INTERVALS.join(', ')} minutos`),
  nullable('expectedStatus').isInt({ min: 100, max: 599 }).withMessage('El código esperado debe estar entre 100 y 599').toInt(),
];

const createSiteRules = [
  body('name').isString().withMessage('El nombre es obligatorio').bail().trim().isLength({ min: 2, max: 120 }).withMessage('El nombre debe tener entre 2 y 120 caracteres'),
  url(body('url')),
  ...siteFields,
];

const updateSiteRules = [
  uuidParam('id'),
  body('name').optional().isString().withMessage('El nombre debe ser texto').bail().trim().isLength({ min: 2, max: 120 }).withMessage('El nombre debe tener entre 2 y 120 caracteres'),
  url(body('url').optional()),
  ...siteFields,
  body('isActive').optional().isBoolean({ strict: true }).withMessage('isActive debe ser true o false'),
];

const rangeRule = query('range').optional().isIn(Object.keys(M.RANGES)).withMessage(`El rango debe ser: ${Object.keys(M.RANGES).join(', ')}`);

const listSitesRules = [
  query('projectId').optional().isUUID().withMessage('projectId no es un identificador válido'),
  query('serverId').optional().isUUID().withMessage('serverId no es un identificador válido'),
  query('includeInactive').optional().isBoolean().withMessage('includeInactive debe ser true o false').toBoolean(),
];

const threshold = (field, label) =>
  body(field).optional().isInt({ min: M.THRESHOLD_MIN, max: M.THRESHOLD_MAX }).withMessage(`${label} debe estar entre ${M.THRESHOLD_MIN} y ${M.THRESHOLD_MAX} %`).toInt();

const serverSettingsRules = [
  uuidParam('serverId'),
  threshold('cpuAlertPct', 'El umbral de CPU'),
  threshold('memoryAlertPct', 'El umbral de memoria'),
  threshold('diskAlertPct', 'El umbral de disco'),
  body('isEnabled').optional().isBoolean({ strict: true }).withMessage('isEnabled debe ser true o false'),
];

const num = (field, { min = 0, max, int = false }) => {
  const chain = body(field).exists({ values: 'null' }).withMessage(`Falta ${field}`).bail();
  return (int ? chain.isInt({ min, max }) : chain.isFloat({ min, max })).withMessage(`${field} fuera de rango`).bail().toFloat();
};

/** Reporte del agente: solo números en rangos razonables (el agente no manda texto libre). */
const agentReportRules = [
  body('agentVersion').isString().withMessage('Falta agentVersion').bail().matches(/^\d{1,3}\.\d{1,3}\.\d{1,3}$/).withMessage('agentVersion no es válida'),
  body('hostname').optional().isString().bail().matches(/^[A-Za-z0-9.-]{0,253}$/).withMessage('hostname no es válido'),
  num('cpuPct', { max: 100 }),
  num('memTotalKb', { min: 1, max: 1e12, int: true }),
  num('memAvailableKb', { max: 1e12, int: true }),
  num('diskTotalKb', { min: 1, max: 1e15, int: true }),
  num('diskUsedKb', { max: 1e15, int: true }),
  num('load1', { max: 10000 }),
  num('load5', { max: 10000 }),
  num('load15', { max: 10000 }),
  num('uptimeSeconds', { max: 4294967295, int: true }),
  body('memAvailableKb').custom((value, { req }) => {
    if (Number(value) > Number(req.body.memTotalKb)) throw new Error('memAvailableKb no puede superar memTotalKb');
    return true;
  }),
  body('diskUsedKb').custom((value, { req }) => {
    if (Number(value) > Number(req.body.diskTotalKb)) throw new Error('diskUsedKb no puede superar diskTotalKb');
    return true;
  }),
];

module.exports = {
  createSiteRules,
  updateSiteRules,
  listSitesRules,
  siteDetailRules: [uuidParam('id'), rangeRule],
  idRules: [uuidParam('id')],
  serverRules: [uuidParam('serverId'), rangeRule],
  serverIdRules: [uuidParam('serverId')],
  domainIdRules: [uuidParam('domainId')],
  serverSettingsRules,
  agentReportRules,
};
