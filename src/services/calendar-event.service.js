'use strict';

/**
 * Eventos del calendario (Fase 21, tarea 21.3).
 *
 * Reglas:
 * - Crea eventos quien ve el calendario (calendar.read): reuniones,
 *   recordatorios u otros; de todo el día (fechas) o con hora (instantes UTC).
 * - Privado: lo ven el creador y sus invitados. De empresa: todos los que ven
 *   el calendario. El superadministrador ve todos.
 * - Solo el creador (o el superadministrador) edita o cancela; un evento
 *   cancelado no se edita. Los invitados son usuarios activos de la empresa.
 * - Cliente y proyecto opcionales: deben existir y ser visibles para quien crea.
 * - Todo queda en auditoría.
 */
const { Op } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, CalendarEvent, CalendarEventAttendee, Client, Project, User } = require('../api/models');
const { tenantWhere } = require('../utils/tenant');
const { findVisibleProject } = require('./project-access.service');
const audit = require('./audit.service');
const notifications = require('./notification.service');
const currencyService = require('./currency.service');

const NOT_FOUND = 'Evento no encontrado';
const FIELDS = ['title', 'description', 'type', 'visibility', 'allDay', 'startDate', 'endDate', 'startsAt', 'endsAt', 'location', 'clientId', 'projectId'];
const invalid = (field, message) => AppError.validation([{ field, location: 'body', message }]);

const include = [
  { model: User, as: 'createdBy', attributes: ['id', 'fullName'], paranoid: false },
  { model: Client, as: 'client', attributes: ['id', 'name'] },
  { model: Project, as: 'project', attributes: ['id', 'code', 'name'] },
  { model: CalendarEventAttendee, as: 'attendees', include: [{ model: User, as: 'user', attributes: ['id', 'fullName'], paranoid: false }] },
];

function serialize(event, actor) {
  return {
    id: event.id,
    title: event.title,
    description: event.description,
    type: event.type,
    visibility: event.visibility,
    allDay: event.allDay,
    startDate: event.startDate,
    endDate: event.endDate,
    startsAt: event.startsAt,
    endsAt: event.endsAt,
    location: event.location,
    client: event.client ? { id: event.client.id, name: event.client.name } : null,
    project: event.project ? { id: event.project.id, code: event.project.code, name: event.project.name } : null,
    createdBy: event.createdBy ? { id: event.createdBy.id, fullName: event.createdBy.fullName } : null,
    attendees: (event.attendees ?? []).map((a) => ({ id: a.user?.id ?? a.userId, fullName: a.user?.fullName ?? null })),
    isCancelled: Boolean(event.cancelledAt),
    cancelledAt: event.cancelledAt,
    canEdit: !event.cancelledAt && (event.createdByUserId === actor.userId || Boolean(actor.isSuperadmin)),
    createdAt: event.createdAt,
  };
}

/** Aviso a los invitados nuevos. */
async function notifyInvited(companyId, event, userIds, actor, transaction) {
  if (userIds.length === 0) return;
  const { timezone } = await currencyService.getBaseCurrency(companyId, transaction);
  const when = event.allDay
    ? `${event.startDate}${event.endDate && event.endDate !== event.startDate ? ` al ${event.endDate}` : ''} (todo el día)`
    : new Intl.DateTimeFormat('es-CO', { timeZone: timezone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(event.startsAt));
  await notifications.notify(
    companyId,
    userIds,
    { type: 'calendar.invited', title: `Te invitaron: ${event.title}`, body: `${when}${event.location ? ` · ${event.location}` : ''}`, linkType: 'calendar_event', linkId: event.id, actorUserId: actor.userId },
    { transaction }
  );
}

const snapshot = (event, attendeeIds) => ({ ...Object.fromEntries(FIELDS.map((f) => [f, event[f] ?? null])), attendeeUserIds: attendeeIds });

/** Condición de visibilidad sobre calendar_events. */
function visibleWhere(companyId, actor) {
  if (actor.isSuperadmin) return tenantWhere(companyId);
  return tenantWhere(companyId, {
    [Op.or]: [
      { visibility: 'company' },
      { createdByUserId: actor.userId },
      { id: { [Op.in]: sequelize.literal(`(SELECT a.event_id FROM calendar_event_attendees a WHERE a.company_id = ${sequelize.escape(companyId)} AND a.user_id = ${sequelize.escape(actor.userId)})`) } },
    ],
  });
}

async function findVisibleEvent(companyId, id, actor, { transaction, lock } = {}) {
  const event = await CalendarEvent.findOne({ where: { ...visibleWhere(companyId, actor), id }, transaction, ...(lock ? { lock: transaction.LOCK.UPDATE } : {}) });
  if (!event) throw AppError.notFound(NOT_FOUND);
  return event;
}

/** Fechas coherentes según sea de todo el día o con hora. */
function normalizeWhen(values) {
  if (values.allDay) {
    if (!values.startDate) throw invalid('startDate', 'Indica el día del evento');
    if (values.endDate && values.endDate < values.startDate) throw invalid('endDate', 'El fin no puede ser anterior al inicio');
    return { ...values, startsAt: null, endsAt: null };
  }
  if (!values.startsAt) throw invalid('startsAt', 'Indica la fecha y hora de inicio');
  if (values.endsAt && new Date(values.endsAt) < new Date(values.startsAt)) throw invalid('endsAt', 'El fin no puede ser anterior al inicio');
  return { ...values, startDate: null, endDate: null };
}

async function assertLinks(companyId, values, actor, transaction) {
  if (values.clientId) {
    if (!actor.can.clients) throw invalid('clientId', 'El cliente no existe o no tienes acceso');
    const client = await Client.findOne({ where: tenantWhere(companyId, { id: values.clientId }), attributes: ['id'], transaction });
    if (!client) throw invalid('clientId', 'El cliente no existe o no tienes acceso');
  }
  if (values.projectId) {
    try {
      await findVisibleProject(companyId, values.projectId, actor, { transaction, attributes: ['id'] });
    } catch (error) {
      if (error.statusCode === 404) throw invalid('projectId', 'El proyecto no existe o no tienes acceso');
      throw error;
    }
  }
}

/** Invitados: usuarios activos de la empresa, sin repetir y sin el creador. */
async function resolveAttendees(companyId, ids, creatorId, transaction) {
  const unique = [...new Set(ids ?? [])].filter((id) => id !== creatorId);
  if (unique.length === 0) return [];
  const found = await User.findAll({ where: tenantWhere(companyId, { id: unique, status: 'active' }), attributes: ['id'], transaction });
  if (found.length !== unique.length) throw invalid('attendeeUserIds', 'Algún invitado no existe o no está activo');
  return unique;
}

async function reload(event, actor, transaction) {
  await event.reload({ include, transaction });
  return serialize(event, actor);
}

/* ---------------------------------------------------------------------- */

async function getById(companyId, id, actor) {
  return reload(await findVisibleEvent(companyId, id, actor), actor);
}

/** Eventos visibles no cancelados que tocan el rango [from, to] (fechas locales; los con hora se filtran después). */
async function listInRange(companyId, { from, to, fromInstant, toInstant, mine }, actor) {
  const where = visibleWhere(companyId, actor);
  where.cancelledAt = null;
  where[Op.and] = [
    {
      [Op.or]: [
        { allDay: true, startDate: { [Op.lte]: to }, [Op.or]: [{ endDate: { [Op.gte]: from } }, { endDate: null, startDate: { [Op.gte]: from } }] },
        { allDay: false, startsAt: { [Op.between]: [fromInstant, toInstant] } },
      ],
    },
  ];
  if (mine) {
    where[Op.and].push({
      [Op.or]: [
        { createdByUserId: actor.userId },
        { id: { [Op.in]: sequelize.literal(`(SELECT a.event_id FROM calendar_event_attendees a WHERE a.company_id = ${sequelize.escape(companyId)} AND a.user_id = ${sequelize.escape(actor.userId)})`) } },
      ],
    });
  }
  const rows = await CalendarEvent.findAll({ where, include, order: [['startDate', 'ASC'], ['startsAt', 'ASC']] });
  return rows.map((e) => serialize(e, actor));
}

async function create(companyId, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const values = normalizeWhen({
      title: data.title,
      description: data.description ?? null,
      type: data.type ?? 'meeting',
      visibility: data.visibility ?? 'private',
      allDay: Boolean(data.allDay),
      startDate: data.startDate ?? null,
      endDate: data.endDate ?? null,
      startsAt: data.startsAt ?? null,
      endsAt: data.endsAt ?? null,
      location: data.location ?? null,
      clientId: data.clientId ?? null,
      projectId: data.projectId ?? null,
    });
    await assertLinks(companyId, values, actor, transaction);
    const attendeeIds = await resolveAttendees(companyId, data.attendeeUserIds, actor.userId, transaction);
    const event = await CalendarEvent.create({ companyId, ...values, createdByUserId: actor.userId }, { transaction });
    if (attendeeIds.length) await CalendarEventAttendee.bulkCreate(attendeeIds.map((userId) => ({ companyId, eventId: event.id, userId })), { transaction });
    await audit.record({ ...actor, action: 'calendar_event.created', entityType: 'calendar_event', entityId: event.id, newValues: snapshot(event, attendeeIds) }, transaction);
    await notifyInvited(companyId, event, attendeeIds, actor, transaction);
    const result = await reload(event, actor, transaction);
    return { event: result, invited: attendeeIds };
  });
}

async function update(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const event = await findVisibleEvent(companyId, id, actor, { transaction, lock: true });
    if (event.createdByUserId !== actor.userId && !actor.isSuperadmin) throw AppError.forbidden('Solo quien creó el evento puede editarlo');
    if (event.cancelledAt) throw AppError.conflict('El evento está cancelado');
    const currentAttendees = (await CalendarEventAttendee.findAll({ where: { eventId: event.id }, transaction })).map((a) => a.userId);
    const before = snapshot(event, currentAttendees);
    const merged = { ...before, ...Object.fromEntries(FIELDS.filter((f) => data[f] !== undefined).map((f) => [f, data[f]])) };
    // Cambiar entre todo el día y con hora: se limpian los campos del otro modo.
    const values = normalizeWhen({ ...merged, allDay: Boolean(merged.allDay) });
    await assertLinks(companyId, { clientId: data.clientId !== undefined ? values.clientId : null, projectId: data.projectId !== undefined ? values.projectId : null }, actor, transaction);

    let attendeeIds = currentAttendees;
    let invited = [];
    if (data.attendeeUserIds !== undefined) {
      attendeeIds = await resolveAttendees(companyId, data.attendeeUserIds, event.createdByUserId, transaction);
      invited = attendeeIds.filter((u) => !currentAttendees.includes(u));
      await CalendarEventAttendee.destroy({ where: { eventId: event.id, userId: { [Op.notIn]: attendeeIds.length ? attendeeIds : [''] } }, transaction });
      if (invited.length) await CalendarEventAttendee.bulkCreate(invited.map((userId) => ({ companyId, eventId: event.id, userId })), { transaction });
    }
    // diffValues normaliza fechas y vacíos: solo cambia lo que de verdad cambió.
    const fieldDiff = audit.diffValues(before, values, FIELDS);
    const changes = fieldDiff ? Object.fromEntries(Object.keys(fieldDiff.newValues).map((f) => [f, values[f] ?? null])) : {};
    const sameAttendees = [...attendeeIds].sort().join() === [...currentAttendees].sort().join();
    const diff = audit.diffValues(before, { ...values, attendeeUserIds: attendeeIds }, [...Object.keys(changes), ...(sameAttendees ? [] : ['attendeeUserIds'])]);
    if (Object.keys(changes).length) await event.update(changes, { transaction });
    if (diff) await audit.record({ ...actor, action: 'calendar_event.updated', entityType: 'calendar_event', entityId: event.id, ...diff }, transaction);
    await notifyInvited(companyId, event, invited, actor, transaction);
    return { event: await reload(event, actor, transaction), invited };
  });
}

async function cancel(companyId, id, actor) {
  return sequelize.transaction(async (transaction) => {
    const event = await findVisibleEvent(companyId, id, actor, { transaction, lock: true });
    if (event.createdByUserId !== actor.userId && !actor.isSuperadmin) throw AppError.forbidden('Solo quien creó el evento puede cancelarlo');
    if (event.cancelledAt) throw AppError.conflict('El evento ya está cancelado');
    await event.update({ cancelledAt: new Date() }, { transaction });
    await audit.record({ ...actor, action: 'calendar_event.cancelled', entityType: 'calendar_event', entityId: event.id }, transaction);
    return reload(event, actor, transaction);
  });
}

module.exports = { getById, listInRange, create, update, cancel, visibleWhere };
