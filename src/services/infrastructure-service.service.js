'use strict';

/**
 * Servicios de infraestructura (Fase 15, tarea 15.2): certificados SSL, bases
 * de datos gestionadas, almacenamiento, backups, APIs, correo, SaaS…
 *
 * Reglas:
 * - Proveedor, servidor, dominio y proyecto son opcionales; al vincularlos
 *   deben ser de la empresa y estar disponibles (proveedor y proyecto no
 *   archivados, servidor no cancelado, dominio activo).
 * - Precio, moneda y periodicidad juntos y solo con infrastructure.financial.
 * - No se borran: cancelar fija la fecha (hoy por defecto); reactivar la limpia.
 *   Todo cambio queda en auditoría. Nunca se guardan credenciales.
 */
const { Op } = require('sequelize');
const { sequelize, Domain, InfrastructureService, Project, Server, Vendor } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { compareDecimal, normalizeDecimal } = require('../utils/decimal');
const audit = require('./audit.service');
const { today, invalid } = require('./finance-document.helpers');
const { assertCostPermission, assertPrice, priceFields, loadRelation, brief } = require('./infrastructure.helpers');

const FIELDS = [
  'name', 'type', 'vendorId', 'serverId', 'domainId', 'projectId', 'planName', 'startedOn', 'renewsOn', 'autoRenew',
  'contractPrice', 'currencyCode', 'billingCycle', 'status', 'cancelledOn', 'credentialsLocation', 'notes',
];
const SORT_FIELDS = { name: 'name', renewsOn: 'renewsOn', createdAt: 'createdAt' };
const NOT_FOUND = 'Servicio no encontrado';

const include = [
  { model: Vendor, as: 'vendor', attributes: ['id', 'name'] },
  { model: Server, as: 'server', attributes: ['id', 'name', 'status'] },
  { model: Domain, as: 'domain', attributes: ['id', 'name', 'status'] },
  { model: Project, as: 'project', attributes: ['id', 'code', 'name'] },
];

function serialize(service, access) {
  return {
    id: service.id,
    name: service.name,
    type: service.type,
    vendor: brief(service.vendor),
    server: brief(service.server, ['id', 'name', 'status']),
    domain: brief(service.domain, ['id', 'name', 'status']),
    project: brief(service.project, ['id', 'code', 'name']),
    planName: service.planName,
    startedOn: service.startedOn,
    renewsOn: service.renewsOn,
    autoRenew: service.autoRenew,
    status: service.status,
    cancelledOn: service.cancelledOn,
    credentialsLocation: service.credentialsLocation,
    notes: service.notes,
    ...priceFields(service, access),
    createdAt: service.createdAt,
    updatedAt: service.updatedAt,
  };
}

const snapshot = (service) => Object.fromEntries(FIELDS.map((f) => [f, service[f] ?? null]));

const normalize = (data) => {
  const values = { ...data };
  if (values.contractPrice !== undefined && values.contractPrice !== null) values.contractPrice = normalizeDecimal(values.contractPrice, 2);
  return values;
};

async function assertRelations(companyId, values, changed, transaction) {
  if (changed.has('vendorId')) await loadRelation('vendor', companyId, 'vendorId', values.vendorId, transaction);
  if (changed.has('serverId')) await loadRelation('server', companyId, 'serverId', values.serverId, transaction);
  if (changed.has('domainId')) await loadRelation('domain', companyId, 'domainId', values.domainId, transaction);
  if (changed.has('projectId')) await loadRelation('project', companyId, 'projectId', values.projectId, transaction);
  await assertPrice(companyId, values, changed, transaction);
  if (values.renewsOn && values.startedOn && values.renewsOn < values.startedOn) {
    throw invalid('renewsOn', 'La renovación no puede ser anterior al inicio');
  }
}

async function reload(service, actor, transaction) {
  await service.reload({ include, transaction });
  return serialize(service, actor);
}

/* ------------------------------------------------------------------ */

async function list(companyId, filters, access) {
  const { page, limit, offset } = getPagination(filters);
  const where = tenantWhere(companyId);
  if (filters.status) where.status = filters.status;
  else if (!filters.includeCancelled) where.status = ['active', 'suspended'];
  for (const field of ['type', 'vendorId', 'serverId', 'domainId', 'projectId']) {
    if (filters[field]) where[field] = filters[field];
  }
  if (filters.renewsBefore) where.renewsOn = { [Op.lte]: filters.renewsBefore };
  if (filters.search) {
    const term = `%${filters.search}%`;
    where[Op.or] = [{ name: { [Op.like]: term } }, { planName: { [Op.like]: term } }];
  }
  const sortField = SORT_FIELDS[filters.sort] ?? 'name';
  const order = filters.order === 'desc' ? 'DESC' : 'ASC';

  const { rows, count } = await InfrastructureService.findAndCountAll({ where, include, order: [[sortField, order], ['name', 'ASC']], limit, offset });
  return { rows: rows.map((s) => serialize(s, access)), meta: buildPaginationMeta({ total: count, page, limit }) };
}

async function getById(companyId, id, access) {
  return serialize(await findInCompany(InfrastructureService, companyId, id, { include, notFoundMessage: NOT_FOUND }), access);
}

async function create(companyId, data, actor) {
  assertCostPermission(data, actor);
  return sequelize.transaction(async (transaction) => {
    const values = normalize(Object.fromEntries(FIELDS.filter((f) => f !== 'cancelledOn').map((f) => [f, data[f] ?? null])));
    values.status = data.status ?? 'active';
    values.autoRenew = data.autoRenew ?? false;
    if (values.status === 'cancelled') values.cancelledOn = data.cancelledOn ?? (await today(companyId, transaction));
    await assertRelations(companyId, values, new Set(Object.keys(values)), transaction);

    const service = await InfrastructureService.create({ companyId, ...values }, { transaction });
    await audit.record(
      { ...actor, action: 'infrastructure_service.created', entityType: 'infrastructure_service', entityId: service.id, newValues: snapshot(service) },
      transaction
    );
    return reload(service, actor, transaction);
  });
}

async function update(companyId, id, data, actor) {
  assertCostPermission(data, actor);
  return sequelize.transaction(async (transaction) => {
    const service = await findInCompany(InfrastructureService, companyId, id, { lock: transaction.LOCK.UPDATE, transaction, notFoundMessage: NOT_FOUND });
    const before = snapshot(service);
    const incoming = normalize(data);
    const changes = Object.fromEntries(
      FIELDS.filter((f) => incoming[f] !== undefined)
        .map((f) => [f, incoming[f] ?? null])
        .filter(([f, value]) => (f === 'contractPrice' && value !== null && before[f] !== null ? compareDecimal(value, before[f]) !== 0 : value !== before[f]))
    );

    const nextStatus = changes.status ?? before.status;
    if (nextStatus === 'cancelled' && before.status !== 'cancelled') {
      changes.cancelledOn = incoming.cancelledOn ?? (await today(companyId, transaction));
    } else if (nextStatus !== 'cancelled' && before.status === 'cancelled') {
      changes.cancelledOn = null;
    } else if (nextStatus !== 'cancelled') {
      delete changes.cancelledOn;
    }

    const merged = { ...before, ...changes };
    await assertRelations(companyId, merged, new Set(Object.keys(changes)), transaction);

    const diff = audit.diffValues(before, merged, Object.keys(changes));
    if (diff) {
      await service.update(changes, { transaction });
      const action =
        changes.status === 'cancelled'
          ? 'infrastructure_service.cancelled'
          : changes.status && before.status === 'cancelled'
            ? 'infrastructure_service.reactivated'
            : 'infrastructure_service.updated';
      await audit.record({ ...actor, action, entityType: 'infrastructure_service', entityId: service.id, ...diff }, transaction);
    }
    return reload(service, actor, transaction);
  });
}

module.exports = { list, getById, create, update };
