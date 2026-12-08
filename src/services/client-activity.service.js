'use strict';

/**
 * Actividades comerciales y seguimientos (Fase 9, tarea 9.4).
 *
 * Reglas:
 * - Toda actividad es de un cliente; la oportunidad y el contacto, si se
 *   indican, deben ser de ese mismo cliente.
 * - Con `scheduledAt` y sin `completedAt` es un seguimiento pendiente (o
 *   vencido si su fecha ya pasó). Sin `scheduledAt` es el registro de algo que
 *   ya ocurrió: `completedAt` es la fecha indicada o ahora.
 * - Las notas no se programan. Ninguna fecha de realización puede ser futura.
 * - Completar un seguimiento guarda la fecha y el resultado; no se completa
 *   dos veces.
 * - El responsable (por defecto, quien la crea) debe ser un usuario activo.
 * - Con el cliente archivado no se crean ni modifican actividades.
 * - Se pueden eliminar (clients.update); la auditoría conserva sus datos.
 */
const { Op, literal } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, Client, ClientActivity, ClientContact, Opportunity, User } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const audit = require('./audit.service');

const FIELDS = [
  'clientId', 'opportunityId', 'contactId', 'type', 'subject', 'details', 'outcome',
  'scheduledAt', 'completedAt', 'assignedUserId',
];
const EDITABLE = ['opportunityId', 'contactId', 'type', 'subject', 'details', 'outcome', 'scheduledAt', 'assignedUserId'];

/** Tolerancia para relojes desajustados al validar "no futura". */
const CLOCK_SKEW_MS = 60_000;

const userAttributes = ['id', 'fullName', 'username', 'status'];
const includes = [
  { model: Client, as: 'client', attributes: ['id', 'name', 'status', 'archivedAt'] },
  { model: Opportunity, as: 'opportunity', attributes: ['id', 'title', 'stage'] },
  { model: ClientContact, as: 'contact', attributes: ['id', 'fullName', 'email', 'phone'] },
  { model: User, as: 'assignedTo', attributes: userAttributes, paranoid: false },
  { model: User, as: 'createdBy', attributes: userAttributes, paranoid: false },
];

const invalid = (field, message) => AppError.validation([{ field, location: 'body', message }]);

function statusOf(activity, now = new Date()) {
  if (activity.completedAt) return 'done';
  return new Date(activity.scheduledAt) < now ? 'overdue' : 'pending';
}

const userSummary = (user) =>
  user ? { id: user.id, fullName: user.fullName, username: user.username, status: user.status } : null;

function serialize(activity) {
  return {
    id: activity.id,
    type: activity.type,
    subject: activity.subject,
    details: activity.details,
    outcome: activity.outcome,
    status: statusOf(activity),
    scheduledAt: activity.scheduledAt,
    completedAt: activity.completedAt,
    client: activity.client
      ? { id: activity.client.id, name: activity.client.name, isArchived: Boolean(activity.client.archivedAt) }
      : null,
    opportunity: activity.opportunity
      ? { id: activity.opportunity.id, title: activity.opportunity.title, stage: activity.opportunity.stage }
      : null,
    contact: activity.contact
      ? { id: activity.contact.id, fullName: activity.contact.fullName, email: activity.contact.email, phone: activity.contact.phone }
      : null,
    assignedTo: userSummary(activity.assignedTo),
    createdBy: userSummary(activity.createdBy),
    createdAt: activity.createdAt,
    updatedAt: activity.updatedAt,
  };
}

const toIso = (value) => (value ? new Date(value).toISOString() : null);

/** Fechas como ISO para comparar y auditar de forma estable. */
const snapshot = (activity) =>
  Object.fromEntries(
    FIELDS.map((field) => [
      field,
      ['scheduledAt', 'completedAt'].includes(field) ? toIso(activity[field]) : activity[field] ?? null,
    ])
  );

function assertNotFuture(field, value, label) {
  if (value && new Date(value).getTime() > Date.now() + CLOCK_SKEW_MS) {
    throw invalid(field, `${label} no puede ser futura`);
  }
}

async function lockClient(companyId, clientId, transaction) {
  const client = await Client.findOne({
    where: tenantWhere(companyId, { id: clientId }),
    lock: transaction.LOCK.UPDATE,
    transaction,
  });
  if (!client) throw invalid('clientId', 'El cliente no existe en la empresa');
  if (client.archivedAt) {
    throw AppError.conflict('El cliente está archivado: desarchívalo antes de gestionar sus actividades');
  }
  return client;
}

async function lockActivity(companyId, id, transaction) {
  const found = await findInCompany(ClientActivity, companyId, id, {
    transaction,
    notFoundMessage: 'Actividad no encontrada',
  });
  await lockClient(companyId, found.clientId, transaction);
  return ClientActivity.findByPk(found.id, { lock: transaction.LOCK.UPDATE, transaction });
}

/** La oportunidad, el contacto y el responsable deben ser coherentes con el cliente y la empresa. */
async function assertRelations(companyId, values, transaction) {
  if (values.opportunityId) {
    const opportunity = await Opportunity.findOne({ where: tenantWhere(companyId, { id: values.opportunityId }), transaction });
    if (!opportunity || opportunity.clientId !== values.clientId) {
      throw invalid('opportunityId', 'La oportunidad no pertenece a este cliente');
    }
  }
  if (values.contactId) {
    const contact = await ClientContact.findOne({ where: tenantWhere(companyId, { id: values.contactId }), transaction });
    if (!contact || contact.clientId !== values.clientId) {
      throw invalid('contactId', 'El contacto no pertenece a este cliente');
    }
  }
  if (values.assignedUserId) {
    const user = await User.findOne({ where: tenantWhere(companyId, { id: values.assignedUserId }), transaction });
    if (!user) throw invalid('assignedUserId', 'El responsable no existe en la empresa');
    if (user.status !== 'active') throw invalid('assignedUserId', 'El responsable debe ser un usuario activo');
  }
}

function assertShape(values) {
  if (values.type === 'note' && values.scheduledAt) {
    throw invalid('scheduledAt', 'Las notas no se programan: registran algo que ya pasó');
  }
  if (!values.scheduledAt && !values.completedAt) {
    throw invalid('scheduledAt', 'Indica cuándo se hará (fecha programada) o registra la actividad como realizada');
  }
}

async function reload(activity, transaction) {
  await activity.reload({ include: includes, transaction });
  return serialize(activity);
}

/* ------------------------------------------------------------------ */

async function list(companyId, filters, { userId }) {
  const { page, limit, offset } = getPagination(filters);
  const where = tenantWhere(companyId);
  const now = new Date();

  if (filters.clientId) where.clientId = filters.clientId;
  if (filters.opportunityId) where.opportunityId = filters.opportunityId;
  if (filters.contactId) where.contactId = filters.contactId;
  if (filters.type) where.type = filters.type;
  if (filters.assignedTo) where.assignedUserId = filters.assignedTo === 'me' ? userId : filters.assignedTo;

  if (filters.status === 'done') where.completedAt = { [Op.ne]: null };
  if (filters.status === 'pending') Object.assign(where, { completedAt: null, scheduledAt: { [Op.gte]: now } });
  if (filters.status === 'overdue') Object.assign(where, { completedAt: null, scheduledAt: { [Op.lt]: now } });
  if (filters.status === 'open') where.completedAt = null; // pendientes + vencidas

  // Fecha de la actividad = la de realización o, si no se ha hecho, la programada.
  const activityDate = literal('COALESCE(`ClientActivity`.`completed_at`, `ClientActivity`.`scheduled_at`)');
  if (filters.from || filters.to) {
    where[Op.and] = [
      ...(filters.from ? [sequelize.where(activityDate, Op.gte, new Date(filters.from))] : []),
      ...(filters.to ? [sequelize.where(activityDate, Op.lte, new Date(filters.to))] : []),
    ];
  }

  // Agenda (sin completar): lo más próximo primero. Historial: lo más reciente primero.
  const agenda = ['pending', 'overdue', 'open'].includes(filters.status);
  const order = agenda ? [['scheduledAt', 'ASC']] : [[activityDate, 'DESC']];

  const { rows, count } = await ClientActivity.findAndCountAll({
    where,
    include: includes,
    order: [...order, ['createdAt', 'DESC']],
    limit,
    offset,
    distinct: true,
  });
  return { rows: rows.map(serialize), meta: buildPaginationMeta({ total: count, page, limit }) };
}

async function getById(companyId, id) {
  const activity = await findInCompany(ClientActivity, companyId, id, {
    include: includes,
    notFoundMessage: 'Actividad no encontrada',
  });
  return serialize(activity);
}

async function create(companyId, data, actor) {
  return sequelize.transaction(async (transaction) => {
    await lockClient(companyId, data.clientId, transaction);

    const values = {
      clientId: data.clientId,
      opportunityId: data.opportunityId ?? null,
      contactId: data.contactId ?? null,
      type: data.type,
      subject: data.subject,
      details: data.details ?? null,
      outcome: data.outcome ?? null,
      scheduledAt: data.scheduledAt ?? null,
      completedAt: data.completedAt ?? null,
      assignedUserId: data.assignedUserId ?? actor.userId,
    };
    // Sin fecha programada es un registro de algo que ya pasó.
    if (!values.scheduledAt && !values.completedAt) values.completedAt = new Date();

    assertShape(values);
    assertNotFuture('completedAt', values.completedAt, 'La fecha de realización');
    await assertRelations(companyId, values, transaction);

    const activity = await ClientActivity.create(
      { companyId, ...values, createdByUserId: actor.userId },
      { transaction }
    );
    await audit.record(
      {
        ...actor,
        action: 'client_activity.created',
        entityType: 'client_activity',
        entityId: activity.id,
        newValues: snapshot(activity),
      },
      transaction
    );
    return reload(activity, transaction);
  });
}

async function update(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const activity = await lockActivity(companyId, id, transaction);
    const before = snapshot(activity);

    const changes = Object.fromEntries(
      EDITABLE.filter((field) => data[field] !== undefined)
        .map((field) => [field, field === 'scheduledAt' ? toIso(data[field]) : data[field] ?? null])
        .filter(([field, value]) => value !== before[field])
    );

    if ('scheduledAt' in changes && before.completedAt) {
      throw AppError.conflict('La actividad ya se realizó: no se reprograma', [{ field: 'scheduledAt', message: 'Ya realizada' }]);
    }

    const merged = { ...before, ...changes };
    assertShape(merged);
    await assertRelations(companyId, {
      clientId: merged.clientId,
      opportunityId: 'opportunityId' in changes ? changes.opportunityId : null,
      contactId: 'contactId' in changes ? changes.contactId : null,
      assignedUserId: 'assignedUserId' in changes ? changes.assignedUserId : null,
    }, transaction);

    const diff = audit.diffValues(before, merged, Object.keys(changes));
    if (diff) {
      await activity.update(changes, { transaction });
      await audit.record(
        { ...actor, action: 'client_activity.updated', entityType: 'client_activity', entityId: activity.id, ...diff },
        transaction
      );
    }
    return reload(activity, transaction);
  });
}

/** Marca como realizada. data: { outcome?, completedAt? } */
async function complete(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const activity = await lockActivity(companyId, id, transaction);
    if (activity.completedAt) throw AppError.conflict('La actividad ya está marcada como realizada');

    const changes = { completedAt: data.completedAt ? new Date(data.completedAt) : new Date() };
    assertNotFuture('completedAt', changes.completedAt, 'La fecha de realización');
    if (data.outcome !== undefined) changes.outcome = data.outcome;

    const before = snapshot(activity);
    const after = { ...before, ...changes, completedAt: toIso(changes.completedAt) };
    await activity.update(changes, { transaction });
    await audit.record(
      {
        ...actor,
        action: 'client_activity.completed',
        entityType: 'client_activity',
        entityId: activity.id,
        ...audit.diffValues(before, after, Object.keys(changes)),
      },
      transaction
    );
    return reload(activity, transaction);
  });
}

async function remove(companyId, id, actor) {
  return sequelize.transaction(async (transaction) => {
    const activity = await lockActivity(companyId, id, transaction);
    const oldValues = snapshot(activity);
    await activity.destroy({ transaction });
    await audit.record(
      { ...actor, action: 'client_activity.deleted', entityType: 'client_activity', entityId: activity.id, oldValues },
      transaction
    );
  });
}

module.exports = { list, getById, create, update, complete, remove };
