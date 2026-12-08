'use strict';

/**
 * Reglas comunes de Infraestructura (servidores, dominios y servicios).
 *
 * - El precio contratado, su moneda y su periodicidad solo los cambia quien
 *   tiene infrastructure.financial (sin él: 403) y van juntos o ninguno.
 * - Las relaciones (proveedor, cliente, proyecto, servidor, dominio) deben ser
 *   de la empresa; al vincularlas no pueden estar archivadas ni canceladas.
 */
const AppError = require('../utils/AppError');
const { Client, Domain, Project, Server, Vendor } = require('../api/models');
const { tenantWhere } = require('../utils/tenant');
const { INFRA_FINANCIAL_FIELDS } = require('../constants/infrastructure');
const currencyService = require('./currency.service');
const { invalid } = require('./finance-document.helpers');

const PRICE_FIELDS = ['contractPrice', 'currencyCode', 'billingCycle'];

function assertCostPermission(data, actor) {
  if (!actor.canSeeCosts && INFRA_FINANCIAL_FIELDS.some((f) => data[f] !== undefined)) {
    throw AppError.forbidden('Registrar o cambiar el precio contratado requiere el permiso infrastructure.financial');
  }
}

/** Precio, moneda y periodicidad van juntos (la base también lo exige). Moneda activa. */
async function assertPrice(companyId, values, changed, transaction) {
  if (changed.has('currencyCode') && values.currencyCode) await currencyService.assertActiveCurrency(companyId, values.currencyCode, transaction);
  const present = PRICE_FIELDS.map((f) => values[f] !== null && values[f] !== undefined);
  if (present.some(Boolean) && !present.every(Boolean)) {
    throw invalid(PRICE_FIELDS[present.indexOf(false)], 'Precio, moneda y periodicidad van juntos: completa los tres o deja los tres vacíos');
  }
}

/** Solo los campos de precio, si el lector puede verlos. */
const priceFields = (record, { canSeeCosts }) =>
  canSeeCosts ? { contractPrice: record.contractPrice, currencyCode: record.currencyCode, billingCycle: record.billingCycle } : {};

const RELATIONS = {
  vendor: { model: Vendor, message: 'El proveedor', blocked: (r) => r.archivedAt && 'está archivado' },
  client: { model: Client, message: 'El cliente', blocked: (r) => r.archivedAt && 'está archivado' },
  project: { model: Project, message: 'El proyecto', blocked: (r) => r.archivedAt && 'está archivado' },
  server: { model: Server, message: 'El servidor', blocked: (r) => r.status === 'cancelled' && 'está cancelado' },
  domain: { model: Domain, message: 'El dominio', blocked: (r) => r.status !== 'active' && 'no está activo' },
};

/**
 * Carga una relación que se está vinculando (solo si cambió) y comprueba que sea
 * de la empresa y esté disponible. Devuelve el registro o null.
 */
async function loadRelation(kind, companyId, field, id, transaction) {
  if (!id) return null;
  const { model, message, blocked } = RELATIONS[kind];
  const record = await model.findOne({ where: tenantWhere(companyId, { id }), transaction });
  if (!record) throw invalid(field, `${message} no existe en la empresa`);
  const reason = blocked(record);
  if (reason) throw invalid(field, `${message} ${reason}`);
  return record;
}

const brief = (record, fields = ['id', 'name']) => (record ? Object.fromEntries(fields.map((f) => [f, record[f]])) : null);

module.exports = { PRICE_FIELDS, assertCostPermission, assertPrice, priceFields, loadRelation, brief };
