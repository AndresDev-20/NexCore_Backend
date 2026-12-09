'use strict';

/**
 * Contratos (Fase 17, tarea 17.1).
 *
 * Reglas:
 * - Código CTR-0001 al crear (consecutivo `contract`, prefijo de Preferencias).
 * - Cliente de la empresa y no archivado. Proyecto opcional: del MISMO cliente
 *   y no archivado. Responsable opcional: usuario activo de la empresa.
 * - Valor pactado y moneda (activa) juntos o ninguno. Fin ≥ inicio.
 *   Renovación automática ⇒ fecha de fin y meses de renovación (1–60).
 * - Estados (POST /:id/status): draft → active (exige inicio) ↔ suspended →
 *   ended (con fecha, ≥ inicio) · cualquiera no final → cancelled (con fecha y
 *   motivo). Terminado y cancelado son finales y terminan sus servicios
 *   recurrentes abiertos en esa misma fecha.
 * - Edición: en borrador, todo menos el código; activo o suspendido, todo menos
 *   cliente y código; terminado o cancelado, solo las notas.
 * - No se borran. Todo cambio queda en auditoría.
 */
const { Op } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, Client, CompanySetting, Contract, Project, User } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { addDays, daysBetween } = require('../utils/dates');
const { compareDecimal, normalizeDecimal } = require('../utils/decimal');
const { CONTRACT_SEQUENCE, CONTRACT_TRANSITIONS, FINAL_CONTRACT_STATUSES } = require('../constants/contracts');
const currencyService = require('./currency.service');
const sequenceService = require('./sequence.service');
const audit = require('./audit.service');
const recurringServices = require('./recurring-service.service');
const { today, invalid } = require('./finance-document.helpers');

const FIELDS = [
  'code', 'clientId', 'projectId', 'ownerUserId', 'title', 'type', 'status', 'signedOn', 'startDate', 'endDate', 'autoRenew',
  'renewalMonths', 'noticeDays', 'contractValue', 'currencyCode', 'terms', 'notes', 'endedOn', 'cancelledOn', 'cancellationReason',
];
const EDITABLE = [
  'clientId', 'projectId', 'ownerUserId', 'title', 'type', 'signedOn', 'startDate', 'endDate', 'autoRenew', 'renewalMonths',
  'noticeDays', 'contractValue', 'currencyCode', 'terms', 'notes',
];
const SORT_FIELDS = { code: 'code', startDate: 'startDate', endDate: 'endDate', createdAt: 'createdAt' };
const NOT_FOUND = 'Contrato no encontrado';
const OPEN_STATUSES = ['draft', 'active', 'suspended'];

const include = [
  { model: Client, as: 'client', attributes: ['id', 'name', 'archivedAt'] },
  { model: Project, as: 'project', attributes: ['id', 'code', 'name'] },
  { model: User, as: 'owner', attributes: ['id', 'fullName'], paranoid: false },
];

/** Fechas derivadas: días para el fin y último día para avisar que no se renueva. */
function derived(contract, day) {
  const open = ['active', 'suspended'].includes(contract.status);
  const noticeDate = contract.endDate && contract.noticeDays !== null && contract.noticeDays !== undefined ? addDays(contract.endDate, -contract.noticeDays) : null;
  return {
    daysToEnd: open && contract.endDate ? daysBetween(day, contract.endDate) : null,
    noticeDate,
    daysToNotice: open && noticeDate ? daysBetween(day, noticeDate) : null,
  };
}

function serialize(contract, day) {
  return {
    id: contract.id,
    code: contract.code,
    title: contract.title,
    type: contract.type,
    status: contract.status,
    client: contract.client ? { id: contract.client.id, name: contract.client.name, isArchived: Boolean(contract.client.archivedAt) } : null,
    project: contract.project ? { id: contract.project.id, code: contract.project.code, name: contract.project.name } : null,
    owner: contract.owner ? { id: contract.owner.id, fullName: contract.owner.fullName } : null,
    signedOn: contract.signedOn,
    startDate: contract.startDate,
    endDate: contract.endDate,
    autoRenew: contract.autoRenew,
    renewalMonths: contract.renewalMonths,
    noticeDays: contract.noticeDays,
    ...derived(contract, day),
    contractValue: contract.contractValue,
    currencyCode: contract.currencyCode,
    terms: contract.terms,
    notes: contract.notes,
    endedOn: contract.endedOn,
    cancelledOn: contract.cancelledOn,
    cancellationReason: contract.cancellationReason,
    createdAt: contract.createdAt,
    updatedAt: contract.updatedAt,
  };
}

const snapshot = (contract) => Object.fromEntries(FIELDS.map((f) => [f, contract[f] ?? null]));

const normalize = (data) => {
  const values = { ...data };
  if (values.contractValue !== undefined && values.contractValue !== null) values.contractValue = normalizeDecimal(values.contractValue, 2);
  return values;
};

/** Valida lo que cambió (y lo que depende de ello). */
async function assertRules(companyId, values, changed, transaction) {
  if (changed.has('clientId')) {
    const client = await Client.findOne({ where: tenantWhere(companyId, { id: values.clientId }), transaction });
    if (!client) throw invalid('clientId', 'El cliente no existe en la empresa');
    if (client.archivedAt) throw invalid('clientId', 'El cliente está archivado');
  }
  if (values.projectId && (changed.has('projectId') || changed.has('clientId'))) {
    const project = await Project.findOne({ where: tenantWhere(companyId, { id: values.projectId }), transaction });
    if (!project) throw invalid('projectId', 'El proyecto no existe en la empresa');
    if (changed.has('projectId') && project.archivedAt) throw invalid('projectId', 'El proyecto está archivado');
    // Fase 32: el proyecto se vende a muchos clientes; el del contrato debe haberlo comprado.
    if (!(await require('./project-buyers.service').hasBought(companyId, project.id, values.clientId, transaction))) {
      throw invalid('projectId', 'Ese cliente no ha comprado el proyecto: registra primero la venta');
    }
  }
  if (changed.has('ownerUserId') && values.ownerUserId) {
    const owner = await User.findOne({ where: tenantWhere(companyId, { id: values.ownerUserId, status: 'active' }), transaction });
    if (!owner) throw invalid('ownerUserId', 'El responsable debe ser un usuario activo de la empresa');
  }
  if ((values.contractValue === null) !== (values.currencyCode === null)) {
    throw invalid(values.contractValue === null ? 'contractValue' : 'currencyCode', 'El valor pactado y su moneda van juntos: completa los dos o deja los dos vacíos');
  }
  if (changed.has('currencyCode') && values.currencyCode) await currencyService.assertActiveCurrency(companyId, values.currencyCode, transaction);
  if (values.endDate && values.startDate && values.endDate < values.startDate) throw invalid('endDate', 'El fin no puede ser anterior al inicio');
  if (values.autoRenew && (!values.endDate || !values.renewalMonths)) {
    throw invalid(values.endDate ? 'renewalMonths' : 'endDate', 'La renovación automática necesita fecha de fin y meses de renovación');
  }
  if (values.status !== 'draft' && values.status !== 'cancelled' && !values.startDate) throw invalid('startDate', 'Un contrato activo necesita fecha de inicio');
}

async function reload(contract, companyId, transaction) {
  await contract.reload({ include, transaction });
  return serialize(contract, await today(companyId, transaction));
}

/**
 * Ejecuta `work` en la transacción recibida (p. ej. la de activar una licencia,
 * Fase 23) o, si no hay, en una nueva.
 */
const inTransaction = (outer, work) => (outer ? work(outer) : sequelize.transaction(work));

const lock = (companyId, id, transaction) => findInCompany(Contract, companyId, id, { lock: transaction.LOCK.UPDATE, transaction, notFoundMessage: NOT_FOUND });

/* ------------------------------------------------------------------ */

/**
 * Listado. Por defecto los vigentes (borrador, activo y suspendido);
 * `status` filtra uno, `includeClosed` incluye terminados y cancelados.
 */
async function list(companyId, filters) {
  const { page, limit, offset } = getPagination(filters);
  const day = await today(companyId);
  const where = tenantWhere(companyId);
  if (filters.status) where.status = filters.status;
  else if (!filters.includeClosed) where.status = OPEN_STATUSES;
  for (const field of ['clientId', 'projectId', 'type', 'ownerUserId']) if (filters[field]) where[field] = filters[field];
  if (filters.endsBefore) where.endDate = { [Op.lte]: filters.endsBefore };
  if (filters.search) {
    const term = `%${filters.search}%`;
    where[Op.or] = [{ code: { [Op.like]: term } }, { title: { [Op.like]: term } }];
  }
  const sortField = SORT_FIELDS[filters.sort] ?? 'code';
  const order = filters.order === 'asc' ? 'ASC' : filters.order === 'desc' ? 'DESC' : sortField === 'code' ? 'DESC' : 'ASC';

  const { rows, count } = await Contract.findAndCountAll({ where, include, order: [[sortField, order], ['code', 'DESC']], limit, offset });
  return { rows: rows.map((c) => serialize(c, day)), meta: buildPaginationMeta({ total: count, page, limit }) };
}

async function getById(companyId, id) {
  const contract = await findInCompany(Contract, companyId, id, { include, notFoundMessage: NOT_FOUND });
  return serialize(contract, await today(companyId));
}

async function create(companyId, data, actor, { transaction: outer } = {}) {
  return inTransaction(outer, async (transaction) => {
    const values = normalize(Object.fromEntries(EDITABLE.map((f) => [f, data[f] ?? null])));
    values.autoRenew = data.autoRenew ?? false;
    values.status = 'draft';
    await assertRules(companyId, values, new Set(Object.keys(values)), transaction);

    const settings = await CompanySetting.findOne({ where: { companyId }, transaction });
    const code = await sequenceService.nextCode(companyId, CONTRACT_SEQUENCE, settings?.contractCodePrefix ?? 'CTR-', transaction);
    const contract = await Contract.create({ companyId, code, ...values }, { transaction });
    await audit.record({ ...actor, action: 'contract.created', entityType: 'contract', entityId: contract.id, newValues: snapshot(contract) }, transaction);
    return reload(contract, companyId, transaction);
  });
}

async function update(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const contract = await lock(companyId, id, transaction);
    const before = snapshot(contract);
    const incoming = normalize(data);
    const allowed = contract.status === 'draft' ? EDITABLE : FINAL_CONTRACT_STATUSES.includes(contract.status) ? ['notes'] : EDITABLE.filter((f) => f !== 'clientId');
    const blocked = EDITABLE.find((f) => incoming[f] !== undefined && !allowed.includes(f));
    if (blocked) {
      const message = FINAL_CONTRACT_STATUSES.includes(contract.status)
        ? 'El contrato está terminado o cancelado: solo se pueden cambiar sus notas'
        : 'El cliente de un contrato activo no cambia: cancélalo y crea otro';
      throw AppError.conflict(message, [{ field: blocked, message: 'No editable en este estado' }]);
    }

    const changes = Object.fromEntries(
      allowed
        .filter((f) => incoming[f] !== undefined)
        .map((f) => [f, incoming[f] ?? null])
        .filter(([f, value]) => (f === 'contractValue' && value !== null && before[f] !== null ? compareDecimal(value, before[f]) !== 0 : value !== before[f]))
    );
    if ('autoRenew' in changes && changes.autoRenew === null) changes.autoRenew = false;
    const merged = { ...before, ...changes };
    await assertRules(companyId, merged, new Set(Object.keys(changes)), transaction);

    const diff = audit.diffValues(before, merged, Object.keys(changes));
    if (diff) {
      await contract.update(changes, { transaction });
      await audit.record({ ...actor, action: 'contract.updated', entityType: 'contract', entityId: contract.id, ...diff }, transaction);
    }
    return reload(contract, companyId, transaction);
  });
}

/**
 * Cambio de estado. data: { status, date?, reason? }
 * - active: desde borrador (exige inicio) o suspendido.
 * - ended: con fecha (hoy por defecto), no anterior al inicio.
 * - cancelled: con fecha (hoy por defecto) y motivo. Exige contracts.delete
 *   (lo valida el controlador).
 */
async function changeStatus(companyId, id, data, actor, { transaction: outer } = {}) {
  return inTransaction(outer, async (transaction) => {
    const contract = await lock(companyId, id, transaction);
    const from = contract.status;
    const to = data.status;
    if (from === to) throw AppError.conflict('El contrato ya está en ese estado');
    if (!CONTRACT_TRANSITIONS[from].includes(to)) {
      throw AppError.conflict(
        FINAL_CONTRACT_STATUSES.includes(from)
          ? 'El contrato está terminado o cancelado: una renovación o un acuerdo nuevo se registra como otro contrato'
          : `Un contrato en este estado no puede pasar a ese estado`
      );
    }

    const day = data.date ?? (await today(companyId, transaction));
    const changes = { status: to };
    if (to === 'ended') {
      if (contract.startDate && day < contract.startDate) throw invalid('date', 'La fecha de terminación no puede ser anterior al inicio');
      changes.endedOn = day;
    }
    if (to === 'cancelled') {
      if (!data.reason) throw invalid('reason', 'Escribe el motivo de la cancelación');
      changes.cancelledOn = day;
      changes.cancellationReason = data.reason;
    }
    const before = snapshot(contract);
    await assertRules(companyId, { ...before, ...changes }, new Set(), transaction);

    await contract.update(changes, { transaction });
    // Terminar o cancelar el contrato termina sus servicios recurrentes abiertos en la misma fecha.
    if (FINAL_CONTRACT_STATUSES.includes(to)) await recurringServices.endAllForContract(companyId, contract.id, day, actor, transaction);
    const actions = { active: from === 'draft' ? 'contract.activated' : 'contract.resumed', suspended: 'contract.suspended', ended: 'contract.ended', cancelled: 'contract.cancelled' };
    await audit.record(
      { ...actor, action: actions[to], entityType: 'contract', entityId: contract.id, ...audit.diffValues(before, { ...before, ...changes }, Object.keys(changes)) },
      transaction
    );
    return reload(contract, companyId, transaction);
  });
}

module.exports = { list, getById, create, update, changeStatus };
