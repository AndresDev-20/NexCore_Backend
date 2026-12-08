'use strict';

/**
 * Notificaciones (Fase 21, tarea 21.4).
 *
 * `notify` es el ÚNICO punto por donde salen los avisos. Según las
 * preferencias de cada usuario (Fase 29) lo deja en su bandeja, en la bandeja
 * de salida del correo, o en ambas. Un canal nuevo (WhatsApp) se agrega aquí,
 * sin tocar a quien notifica (ver docs/ARCHITECTURE.md, «Canales de avisos»).
 *
 * Reglas:
 * - Nunca se notifica a quien hizo la acción.
 * - Con `dedupeKey`, un usuario recibe ese aviso una sola vez por canal
 *   (índices únicos); quien ya lo tiene en la bandeja no lo recibe de nuevo.
 * - Cada usuario ve y marca solo sus avisos.
 * - El correo va solo a usuarios activos con dirección y si el SMTP está configurado.
 */
const { Op, QueryTypes } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, Notification, User } = require('../api/models');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { CHANNELS, linkPath } = require('../constants/notifications');
const preferences = require('./notification-preference.service');
const email = require('./email.service');

/**
 * Crea los avisos de `userIds` (sin repetir, sin el actor). Dentro de la
 * transacción de la acción, si la hay: si la acción se revierte, el aviso también.
 * payload: { type, title, body?, linkType?, linkId?, dedupeKey?, actorUserId? }
 * Devuelve cuántos avisos nuevos se crearon en la bandeja.
 */
async function notify(companyId, userIds, payload, { transaction } = {}) {
  const recipients = [...new Set(userIds.filter(Boolean))].filter((id) => id !== payload.actorUserId);
  if (recipients.length === 0) return 0;
  // Con clave de duplicado: fuera quienes ya lo recibieron (el índice único cubre las carreras).
  let pending = recipients;
  if (payload.dedupeKey) {
    const existing = await Notification.findAll({ where: { userId: recipients, dedupeKey: payload.dedupeKey }, attributes: ['userId'], transaction });
    const already = new Set(existing.map((n) => n.userId));
    pending = recipients.filter((id) => !already.has(id));
    if (pending.length === 0) return 0;
  }
  const channels = await preferences.resolve(companyId, pending, payload.type, { transaction });

  if (channels.email.length && email.isEnabled()) {
    const users = await User.findAll({ where: { id: channels.email, companyId, status: 'active' }, attributes: ['id', 'email', 'fullName'], transaction });
    await email.enqueueMany(companyId, users, { ...payload, linkPath: linkPath(payload.linkType, payload.linkId) }, { transaction });
  }

  if (channels.inApp.length === 0) return 0;
  const rows = channels.inApp.map((userId) => ({
    companyId,
    userId,
    type: payload.type,
    title: String(payload.title).slice(0, 200),
    body: payload.body ? String(payload.body).slice(0, 500) : null,
    linkType: payload.linkType ?? null,
    linkId: payload.linkId ?? null,
    dedupeKey: payload.dedupeKey ?? null,
    actorUserId: payload.actorUserId ?? null,
  }));
  await Notification.bulkCreate(rows, { transaction, ignoreDuplicates: Boolean(payload.dedupeKey) });
  return rows.length;
}

/** Usuarios activos de la empresa con un permiso (el superadministrador, siempre). */
async function usersWithPermission(companyId, permissionKey, { transaction } = {}) {
  const rows = await sequelize.query(
    `SELECT DISTINCT u.id FROM users u
       JOIN user_roles ur ON ur.user_id = u.id
       JOIN roles r ON r.id = ur.role_id AND r.company_id = :companyId
       LEFT JOIN role_permissions rp ON rp.role_id = r.id
       LEFT JOIN permissions p ON p.id = rp.permission_id
      WHERE u.company_id = :companyId AND u.status = 'active' AND u.deleted_at IS NULL
        AND (r.slug = 'superadmin' OR p.\`key\` = :permissionKey)`,
    { replacements: { companyId, permissionKey }, type: QueryTypes.SELECT, transaction }
  );
  return rows.map((r) => r.id);
}

/** Usuario activo vinculado a un colaborador (para avisar al responsable de una tarea). */
async function userOfEmployee(companyId, employeeId, { transaction } = {}) {
  if (!employeeId) return null;
  const [row] = await sequelize.query(
    `SELECT u.id FROM employees e JOIN users u ON u.id = e.user_id AND u.status = 'active' AND u.deleted_at IS NULL
      WHERE e.id = :employeeId AND e.company_id = :companyId`,
    { replacements: { companyId, employeeId }, type: QueryTypes.SELECT, transaction }
  );
  return row?.id ?? null;
}

const serialize = (n) => ({
  id: n.id,
  type: n.type,
  title: n.title,
  body: n.body,
  link: n.linkType ? { type: n.linkType, id: n.linkId } : null,
  actor: n.actor ? { id: n.actor.id, fullName: n.actor.fullName } : null,
  isRead: Boolean(n.readAt),
  readAt: n.readAt,
  createdAt: n.createdAt,
});

/** Bandeja del usuario, más reciente primero. Filtro: unread=true. meta.unread = sin leer. */
async function list(companyId, userId, filters) {
  const { page, limit, offset } = getPagination(filters);
  const where = { companyId, userId, ...(filters.unread ? { readAt: null } : {}) };
  const [{ rows, count }, unread] = await Promise.all([
    Notification.findAndCountAll({
      where,
      include: [{ model: User, as: 'actor', attributes: ['id', 'fullName'], paranoid: false }],
      order: [['createdAt', 'DESC'], ['id', 'ASC']],
      limit,
      offset,
    }),
    Notification.count({ where: { companyId, userId, readAt: null } }),
  ]);
  return { rows: rows.map(serialize), meta: { ...buildPaginationMeta({ total: count, page, limit }), unread } };
}

async function unreadCount(companyId, userId) {
  return { unread: await Notification.count({ where: { companyId, userId, readAt: null } }) };
}

/** Marca una como leída (solo las propias; ajena → 404). */
async function markRead(companyId, userId, id) {
  const notification = await Notification.findOne({ where: { id, companyId, userId } });
  if (!notification) throw AppError.notFound('Notificación no encontrada');
  if (!notification.readAt) await notification.update({ readAt: new Date() });
  return serialize(notification);
}

async function markAllRead(companyId, userId) {
  const [updated] = await Notification.update({ readAt: new Date() }, { where: { companyId, userId, readAt: null } });
  return { updated };
}

/** Borra avisos leídos con más de `days` días (mantenimiento del recordatorio diario). */
async function purgeRead(days, now = new Date()) {
  return Notification.destroy({ where: { readAt: { [Op.lt]: new Date(now.getTime() - days * 86_400_000) } } });
}

module.exports = { CHANNELS, notify, usersWithPermission, userOfEmployee, list, unreadCount, markRead, markAllRead, purgeRead };
