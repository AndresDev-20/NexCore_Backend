'use strict';

/**
 * Dominios (Fase 15, tarea 15.2).
 *
 * Reglas:
 * - El nombre es el dominio en minúsculas (nexoon.co) y no se repite en la empresa.
 * - Registrador (proveedor), proyecto, cliente y servidor son opcionales; al
 *   vincularlos deben ser de la empresa, no estar archivados ni (el servidor)
 *   cancelado. Si el proyecto tiene cliente, el cliente del dominio es ese
 *   (se completa solo si no se indica; otro distinto → 422).
 * - Precio, moneda y periodicidad juntos y solo con infrastructure.financial.
 * - "Vencido" se calcula: activo con vencimiento anterior a hoy.
 * - No se borran: transferido o cancelado lleva fecha de fin (hoy por defecto);
 *   volver a activo la limpia. Todo cambio queda en auditoría.
 */
const { Op, UniqueConstraintError } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, Client, Domain, Project, Server, Vendor } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { compareDecimal, normalizeDecimal } = require('../utils/decimal');
const audit = require('./audit.service');
const { sslOf } = require('./ssl-monitor.service');
const { today, invalid } = require('./finance-document.helpers');
const { assertCostPermission, assertPrice, priceFields, loadRelation, brief } = require('./infrastructure.helpers');

const FIELDS = [
  'name', 'registrarVendorId', 'projectId', 'clientId', 'serverId', 'dnsProvider', 'registeredOn', 'expiresOn',
  'autoRenew', 'contractPrice', 'currencyCode', 'billingCycle', 'status', 'endedOn', 'credentialsLocation', 'notes',
];
const ENDED_STATUSES = ['transferred', 'cancelled'];
const SORT_FIELDS = { name: 'name', expiresOn: 'expiresOn', createdAt: 'createdAt' };

const include = [
  { model: Vendor, as: 'registrar', attributes: ['id', 'name'] },
  { model: Project, as: 'project', attributes: ['id', 'code', 'name'] },
  { model: Client, as: 'client', attributes: ['id', 'name'] },
  { model: Server, as: 'server', attributes: ['id', 'name', 'status'] },
];

function serialize(domain, access, day) {
  return {
    id: domain.id,
    name: domain.name,
    registrar: brief(domain.registrar),
    project: brief(domain.project, ['id', 'code', 'name']),
    client: brief(domain.client),
    server: brief(domain.server, ['id', 'name', 'status']),
    dnsProvider: domain.dnsProvider,
    registeredOn: domain.registeredOn,
    expiresOn: domain.expiresOn,
    autoRenew: domain.autoRenew,
    status: domain.status,
    isExpired: domain.status === 'active' && Boolean(domain.expiresOn) && domain.expiresOn < day,
    endedOn: domain.endedOn,
    credentialsLocation: domain.credentialsLocation,
    notes: domain.notes,
    // Último chequeo del certificado (Fase 29); null si aún no se revisó.
    ssl: domain.sslCheckedAt !== undefined ? sslOf(domain) : null,
    ...priceFields(domain, access),
    createdAt: domain.createdAt,
    updatedAt: domain.updatedAt,
  };
}

const snapshot = (domain) => Object.fromEntries(FIELDS.map((f) => [f, domain[f] ?? null]));

const duplicate = () => AppError.conflict('Ya existe un dominio con ese nombre', [{ field: 'name', message: 'Dominio ya registrado' }]);

const normalize = (data) => {
  const values = { ...data };
  if (values.contractPrice !== undefined && values.contractPrice !== null) values.contractPrice = normalizeDecimal(values.contractPrice, 2);
  return values;
};

/** Valida lo que cambió y, si el proyecto tiene un solo comprador, lo usa como cliente del dominio. */
async function assertRelations(companyId, values, changed, transaction) {
  if (changed.has('registrarVendorId')) await loadRelation('vendor', companyId, 'registrarVendorId', values.registrarVendorId, transaction);
  if (changed.has('serverId')) await loadRelation('server', companyId, 'serverId', values.serverId, transaction);
  if (changed.has('clientId')) await loadRelation('client', companyId, 'clientId', values.clientId, transaction);
  if (changed.has('projectId') || changed.has('clientId')) {
    const project = changed.has('projectId')
      ? await loadRelation('project', companyId, 'projectId', values.projectId, transaction)
      : values.projectId && (await Project.findOne({ where: tenantWhere(companyId, { id: values.projectId }), transaction }));
    // Fase 32: un proyecto tiene varios compradores. Si solo tiene uno, es el
    // cliente del dominio por defecto; si se indica el cliente, debe haberlo comprado.
    if (project) {
      const buyers = (await require('./project-buyers.service').buyersByProject(companyId, [project.id], { transaction })).get(project.id) ?? [];
      if (!values.clientId && buyers.length === 1) values.clientId = buyers[0].id;
      else if (values.clientId && buyers.length > 0 && !buyers.some((b) => b.id === values.clientId)) {
        throw invalid('clientId', 'Ese cliente no ha comprado el proyecto');
      }
    }
  }
  await assertPrice(companyId, values, changed, transaction);
  if (values.expiresOn && values.registeredOn && values.expiresOn < values.registeredOn) {
    throw invalid('expiresOn', 'El vencimiento no puede ser anterior al registro');
  }
}

async function reload(domain, companyId, actor, transaction) {
  await domain.reload({ include, transaction });
  return serialize(domain, actor, await today(companyId, transaction));
}

/* ------------------------------------------------------------------ */

async function list(companyId, filters, access) {
  const { page, limit, offset } = getPagination(filters);
  const day = await today(companyId);
  const where = tenantWhere(companyId);
  if (filters.status) where.status = filters.status;
  else if (!filters.includeEnded) where.status = 'active';
  for (const field of ['projectId', 'clientId', 'serverId', 'registrarVendorId']) {
    if (filters[field]) where[field] = filters[field];
  }
  if (filters.expiresBefore) where.expiresOn = { [Op.lte]: filters.expiresBefore };
  if (filters.expired) {
    where.status = 'active';
    where.expiresOn = { [Op.lt]: day };
  }
  if (filters.search) where.name = { [Op.like]: `%${filters.search.toLowerCase()}%` };
  const sortField = SORT_FIELDS[filters.sort] ?? 'name';
  const order = filters.order === 'desc' ? 'DESC' : 'ASC';

  const { rows, count } = await Domain.findAndCountAll({ where, include, order: [[sortField, order], ['name', 'ASC']], limit, offset });
  return { rows: rows.map((d) => serialize(d, access, day)), meta: buildPaginationMeta({ total: count, page, limit }) };
}

async function getById(companyId, id, access) {
  const domain = await findInCompany(Domain, companyId, id, { include, notFoundMessage: 'Dominio no encontrado' });
  return serialize(domain, access, await today(companyId));
}

async function create(companyId, data, actor) {
  assertCostPermission(data, actor);
  try {
    return await sequelize.transaction(async (transaction) => {
      const values = normalize(Object.fromEntries(FIELDS.filter((f) => f !== 'endedOn').map((f) => [f, data[f] ?? null])));
      values.status = data.status ?? 'active';
      values.autoRenew = data.autoRenew ?? false;
      if (ENDED_STATUSES.includes(values.status)) values.endedOn = data.endedOn ?? (await today(companyId, transaction));
      await assertRelations(companyId, values, new Set(Object.keys(values)), transaction);

      const domain = await Domain.create({ companyId, ...values }, { transaction });
      await audit.record({ ...actor, action: 'domain.created', entityType: 'domain', entityId: domain.id, newValues: snapshot(domain) }, transaction);
      return reload(domain, companyId, actor, transaction);
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw duplicate();
    throw error;
  }
}

async function update(companyId, id, data, actor) {
  assertCostPermission(data, actor);
  try {
    return await sequelize.transaction(async (transaction) => {
      const domain = await findInCompany(Domain, companyId, id, { lock: transaction.LOCK.UPDATE, transaction, notFoundMessage: 'Dominio no encontrado' });
      const before = snapshot(domain);
      const incoming = normalize(data);
      const changes = Object.fromEntries(
        FIELDS.filter((f) => incoming[f] !== undefined)
          .map((f) => [f, incoming[f] ?? null])
          .filter(([f, value]) => (f === 'contractPrice' && value !== null && before[f] !== null ? compareDecimal(value, before[f]) !== 0 : value !== before[f]))
      );

      // Estado: transferir o cancelar fija la fecha de fin; reactivar la limpia.
      const nextStatus = changes.status ?? before.status;
      const wasEnded = ENDED_STATUSES.includes(before.status);
      if (ENDED_STATUSES.includes(nextStatus)) {
        if (!wasEnded) changes.endedOn = incoming.endedOn ?? (await today(companyId, transaction));
      } else if (wasEnded) {
        changes.endedOn = null;
      } else {
        delete changes.endedOn;
      }

      const merged = { ...before, ...changes };
      await assertRelations(companyId, merged, new Set(Object.keys(changes)), transaction);
      if (merged.clientId !== before.clientId) changes.clientId = merged.clientId;

      const diff = audit.diffValues(before, merged, Object.keys(changes));
      if (diff) {
        await domain.update(changes, { transaction });
        const action = changes.status
          ? ENDED_STATUSES.includes(changes.status) ? `domain.${changes.status}` : wasEnded ? 'domain.reactivated' : 'domain.updated'
          : 'domain.updated';
        await audit.record({ ...actor, action, entityType: 'domain', entityId: domain.id, ...diff }, transaction);
      }
      return reload(domain, companyId, actor, transaction);
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw duplicate();
    throw error;
  }
}

module.exports = { list, getById, create, update };
