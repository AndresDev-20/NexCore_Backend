'use strict';

/**
 * Servidores (Fase 15, tarea 15.1).
 *
 * Reglas:
 * - Nunca se guardan contraseñas, llaves SSH ni tokens: solo
 *   `credentialsLocation` (dónde están).
 * - El precio contratado, su moneda y su periodicidad van juntos y solo los ve
 *   y modifica quien tiene infrastructure.financial (sin él no viajan en la
 *   respuesta y enviarlos responde 403).
 * - Proveedor (opcional): de la empresa y no archivado. Moneda activa.
 * - No se borran: se cancelan. Al cancelar se cierra el prorrateo vigente en la
 *   fecha de cancelación; reactivar no lo reabre (se define un reparto nuevo).
 * - El nombre no se repite en la empresa. Todo cambio queda en auditoría.
 */
const { Op, UniqueConstraintError } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, Project, Server, ServerProject, Vendor } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { compareDecimal, normalizeDecimal, subtractDecimal, addDecimal } = require('../utils/decimal');
const { assertCostPermission, assertPrice, priceFields } = require('./infrastructure.helpers');
const audit = require('./audit.service');
const { today, invalid } = require('./finance-document.helpers');

const FIELDS = [
  'name', 'vendorId', 'kind', 'status', 'ipAddress', 'hostname', 'operatingSystem', 'region', 'planName',
  'cpuCores', 'ramGb', 'storageGb', 'bandwidthTb', 'contractPrice', 'currencyCode', 'billingCycle',
  'contractedOn', 'renewsOn', 'autoRenew', 'credentialsLocation', 'notes', 'cancelledOn',
];
const DECIMAL_FIELDS = { ramGb: 2, storageGb: 2, bandwidthTb: 2, contractPrice: 2 };
const SORT_FIELDS = { name: 'name', renewsOn: 'renewsOn', createdAt: 'createdAt' };

const vendorInclude = { model: Vendor, as: 'vendor', attributes: ['id', 'name'] };

/** El reparto vigente en `day`, para mostrarlo con el servidor. */
const allocationInclude = (day) => ({
  model: ServerProject,
  as: 'allocations',
  required: false,
  where: { validFrom: { [Op.lte]: day }, [Op.or]: [{ validTo: null }, { validTo: { [Op.gte]: day } }] },
  include: [{ model: Project, as: 'project', attributes: ['id', 'code', 'name', 'archivedAt'] }],
});

function serialize(server, { canSeeCosts }) {
  const allocations = (server.allocations ?? [])
    .map((a) => ({ projectId: a.projectId, code: a.project?.code, name: a.project?.name, allocationPct: a.allocationPct }))
    .sort((a, b) => compareDecimal(b.allocationPct, a.allocationPct) || String(a.code).localeCompare(String(b.code)));
  const allocatedPct = allocations.reduce((sum, a) => addDecimal(sum, a.allocationPct), '0.00');
  const data = {
    id: server.id,
    name: server.name,
    vendor: server.vendor ? { id: server.vendor.id, name: server.vendor.name } : null,
    kind: server.kind,
    status: server.status,
    ipAddress: server.ipAddress,
    hostname: server.hostname,
    operatingSystem: server.operatingSystem,
    region: server.region,
    planName: server.planName,
    cpuCores: server.cpuCores,
    ramGb: server.ramGb,
    storageGb: server.storageGb,
    bandwidthTb: server.bandwidthTb,
    contractedOn: server.contractedOn,
    renewsOn: server.renewsOn,
    autoRenew: server.autoRenew,
    credentialsLocation: server.credentialsLocation,
    notes: server.notes,
    cancelledOn: server.cancelledOn,
    /** Reparto vigente hoy: lo no asignado es costo general de Nexoon. */
    allocation: { projects: allocations, allocatedPct, unallocatedPct: subtractDecimal('100', allocatedPct) },
    createdAt: server.createdAt,
    updatedAt: server.updatedAt,
  };
  return { ...data, ...priceFields(server, { canSeeCosts }) };
}

const snapshot = (server) => Object.fromEntries(FIELDS.map((f) => [f, server[f] ?? null]));

const duplicate = () => AppError.conflict('Ya existe un servidor con ese nombre', [{ field: 'name', message: 'Nombre en uso' }]);

async function assertRelations(companyId, values, changed, transaction) {
  if (changed.has('vendorId') && values.vendorId) {
    const vendor = await Vendor.findOne({ where: tenantWhere(companyId, { id: values.vendorId }), transaction });
    if (!vendor) throw invalid('vendorId', 'El proveedor no existe en la empresa');
    if (vendor.archivedAt) throw invalid('vendorId', 'El proveedor está archivado');
  }
  await assertPrice(companyId, values, changed, transaction);
  if (values.renewsOn && values.contractedOn && values.renewsOn < values.contractedOn) {
    throw invalid('renewsOn', 'La renovación no puede ser anterior a la contratación');
  }
}

/** Cierra el reparto vigente en `date` (se cancela el servidor ese día). */
async function closeAllocationsAt(companyId, serverId, date, transaction) {
  const future = await ServerProject.count({ where: { companyId, serverId, validFrom: { [Op.gt]: date } }, transaction });
  if (future > 0) throw invalid('cancelledOn', 'Hay un reparto que empieza después de esa fecha: elige una fecha de cancelación posterior');
  await ServerProject.update(
    { validTo: date },
    { where: { companyId, serverId, [Op.or]: [{ validTo: null }, { validTo: { [Op.gt]: date } }] }, transaction }
  );
}

async function reload(server, companyId, actor, transaction) {
  await server.reload({ include: [vendorInclude, allocationInclude(await today(companyId, transaction))], transaction });
  return serialize(server, actor);
}

/* ------------------------------------------------------------------ */

async function list(companyId, filters, access) {
  const { page, limit, offset } = getPagination(filters);
  const day = await today(companyId);
  const where = tenantWhere(companyId);
  if (filters.status) where.status = filters.status;
  else if (!filters.includeCancelled) where.status = ['active', 'suspended'];
  if (filters.kind) where.kind = filters.kind;
  if (filters.vendorId) where.vendorId = filters.vendorId;
  if (filters.renewsBefore) where.renewsOn = { [Op.lte]: filters.renewsBefore };
  if (filters.search) {
    const term = `%${filters.search}%`;
    where[Op.or] = [{ name: { [Op.like]: term } }, { hostname: { [Op.like]: term } }, { ipAddress: { [Op.like]: term } }];
  }
  if (filters.projectId) {
    // Servidores con una parte asignada hoy a ese proyecto.
    const ids = await ServerProject.findAll({
      attributes: ['serverId'],
      where: { companyId, projectId: filters.projectId, validFrom: { [Op.lte]: day }, [Op.or]: [{ validTo: null }, { validTo: { [Op.gte]: day } }] },
      raw: true,
    });
    where.id = ids.map((r) => r.serverId);
  }
  const sortField = SORT_FIELDS[filters.sort] ?? 'name';
  const order = filters.order === 'desc' ? 'DESC' : 'ASC';

  const { rows, count } = await Server.findAndCountAll({
    where,
    include: [vendorInclude, allocationInclude(day)],
    order: [[sortField, order], ['name', 'ASC']],
    limit,
    offset,
    distinct: true,
  });
  return { rows: rows.map((s) => serialize(s, access)), meta: buildPaginationMeta({ total: count, page, limit }) };
}

async function getById(companyId, id, access) {
  const day = await today(companyId);
  const server = await findInCompany(Server, companyId, id, { include: [vendorInclude, allocationInclude(day)], notFoundMessage: 'Servidor no encontrado' });
  return serialize(server, access);
}

const normalize = (data) => {
  const values = { ...data };
  for (const [field, scale] of Object.entries(DECIMAL_FIELDS)) {
    if (values[field] !== undefined && values[field] !== null) values[field] = normalizeDecimal(values[field], scale);
  }
  return values;
};

async function create(companyId, data, actor) {
  assertCostPermission(data, actor);
  try {
    return await sequelize.transaction(async (transaction) => {
      const values = normalize(Object.fromEntries(FIELDS.filter((f) => f !== 'cancelledOn').map((f) => [f, data[f] ?? null])));
      values.status = data.status ?? 'active';
      values.autoRenew = data.autoRenew ?? false;
      if (values.status === 'cancelled') values.cancelledOn = data.cancelledOn ?? (await today(companyId, transaction));
      await assertRelations(companyId, values, new Set(Object.keys(values)), transaction);

      const server = await Server.create({ companyId, ...values }, { transaction });
      await audit.record({ ...actor, action: 'server.created', entityType: 'server', entityId: server.id, newValues: snapshot(server) }, transaction);
      return reload(server, companyId, actor, transaction);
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
      const server = await findInCompany(Server, companyId, id, { lock: transaction.LOCK.UPDATE, transaction, notFoundMessage: 'Servidor no encontrado' });
      const before = snapshot(server);
      const incoming = normalize(data);
      const changes = Object.fromEntries(
        FIELDS.filter((f) => incoming[f] !== undefined)
          .map((f) => [f, incoming[f] ?? null])
          .filter(([f, value]) => (DECIMAL_FIELDS[f] && value !== null && before[f] !== null ? compareDecimal(value, before[f]) !== 0 : value !== before[f]))
      );

      // Estado: cancelar fija la fecha y cierra el reparto; reactivar limpia la fecha.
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
      if (changes.cancelledOn) await closeAllocationsAt(companyId, server.id, changes.cancelledOn, transaction);

      const diff = audit.diffValues(before, merged, Object.keys(changes));
      if (diff) {
        await server.update(changes, { transaction });
        const action = changes.status === 'cancelled' ? 'server.cancelled' : changes.status && before.status === 'cancelled' ? 'server.reactivated' : 'server.updated';
        await audit.record({ ...actor, action, entityType: 'server', entityId: server.id, ...diff }, transaction);
      }
      return reload(server, companyId, actor, transaction);
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw duplicate();
    throw error;
  }
}

module.exports = { list, getById, create, update };
