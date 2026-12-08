'use strict';

/**
 * Preferencias de avisos por usuario (Fase 29, tarea 29.3).
 *
 * - Cada usuario ve los tipos que puede llegar a recibir (según sus permisos;
 *   tareas e invitaciones, todos) y elige, por tipo, bandeja y correo.
 * - Solo se guarda lo que difiere del valor por defecto: volver al valor por
 *   defecto borra la fila. Así, un tipo nuevo del catálogo llega con su valor
 *   por defecto a todos sin migrar datos.
 * - `resolve` decide, al notificar, quién lo recibe en la bandeja y quién por
 *   correo. No vuelve a revisar permisos: los destinatarios ya los eligió
 *   quien notifica.
 */
const AppError = require('../utils/AppError');
const { sequelize, NotificationPreference, User } = require('../api/models');
const { NOTIFICATION_GROUPS, NOTIFICATION_TYPES, defaultChannels } = require('../constants/notifications');
const email = require('./email.service');

const canReceive = (access, permission) => !permission || access.isSuperadmin || access.permissionSet.has(permission);

/** Tipos visibles para el usuario, en el orden del catálogo. */
function visibleTypes(access) {
  return Object.entries(NOTIFICATION_TYPES).filter(([, entry]) => canReceive(access, entry.permission));
}

/** GET /notifications/preferences */
async function listFor(companyId, userId, access, { transaction } = {}) {
  const [user, saved] = await Promise.all([
    User.findOne({ where: { id: userId, companyId }, attributes: ['email'], transaction }),
    NotificationPreference.findAll({ where: { companyId, userId }, attributes: ['type', 'inApp', 'email'], transaction }),
  ]);
  const byType = new Map(saved.map((row) => [row.type, row]));
  const types = visibleTypes(access).map(([type, entry]) => {
    const defaults = defaultChannels(type);
    const row = byType.get(type);
    return {
      type,
      group: entry.group,
      groupLabel: NOTIFICATION_GROUPS[entry.group],
      label: entry.label,
      description: entry.description,
      inApp: row ? row.inApp : defaults.inApp,
      email: row ? row.email : defaults.email,
      defaults,
    };
  });
  return {
    // Correo encendido en el servidor y dirección del usuario (sin ella, no le llega correo).
    emailAvailable: email.isEnabled(),
    emailAddress: user?.email ?? null,
    types,
  };
}

/**
 * PUT /notifications/preferences. items: [{ type, inApp, email }] (solo los
 * que cambian; los demás quedan como estaban). Un tipo que el usuario no
 * puede recibir → 422.
 */
async function update(companyId, userId, access, items) {
  const visible = new Set(visibleTypes(access).map(([type]) => type));
  const errors = items
    .map((item, index) => (visible.has(item.type) ? null : { field: `preferences[${index}].type`, location: 'body', message: `Tipo de aviso no disponible: "${item.type}"` }))
    .filter(Boolean);
  if (errors.length) throw AppError.validation(errors);
  const repeated = items.find((item, i) => items.findIndex((other) => other.type === item.type) !== i);
  if (repeated) throw AppError.validation([{ field: 'preferences', location: 'body', message: `El tipo "${repeated.type}" está repetido` }]);

  await sequelize.transaction(async (transaction) => {
    for (const item of items) {
      const defaults = defaultChannels(item.type);
      const where = { companyId, userId, type: item.type };
      if (item.inApp === defaults.inApp && item.email === defaults.email) {
        await NotificationPreference.destroy({ where, transaction });
        continue;
      }
      const existing = await NotificationPreference.findOne({ where, transaction, lock: transaction.LOCK.UPDATE });
      if (existing) await existing.update({ inApp: item.inApp, email: item.email }, { transaction });
      else await NotificationPreference.create({ ...where, inApp: item.inApp, email: item.email }, { transaction });
    }
  });
  return listFor(companyId, userId, access);
}

/**
 * Canales de un tipo para varios usuarios: { inApp: [ids], email: [ids] }.
 * Sin preferencia guardada, el valor por defecto del tipo.
 */
async function resolve(companyId, userIds, type, { transaction } = {}) {
  const defaults = defaultChannels(type);
  const saved = await NotificationPreference.findAll({ where: { companyId, userId: userIds, type }, attributes: ['userId', 'inApp', 'email'], transaction });
  const byUser = new Map(saved.map((row) => [row.userId, row]));
  const result = { inApp: [], email: [] };
  for (const userId of userIds) {
    const channels = byUser.get(userId) ?? defaults;
    if (channels.inApp) result.inApp.push(userId);
    if (channels.email) result.email.push(userId);
  }
  return result;
}

module.exports = { listFor, update, resolve, visibleTypes };
