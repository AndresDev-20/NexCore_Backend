'use strict';

/**
 * Reporte de auditoría (Fase 29, tarea 29.1): quién hizo qué y cuándo, para
 * revisar y exportar. Permiso: audit.read. Nunca incluye valores anteriores ni
 * nuevos (pueden tener datos protegidos): solo la acción, el registro, la IP y
 * la fecha en la zona horaria de la empresa.
 */
const { QueryTypes } = require('sequelize');
const { sequelize } = require('../api/models');
const { addDays, startOfDayIn } = require('../utils/dates');
const { describeAction, entityLabel, SECURITY_ACTIONS } = require('../constants/audit-labels');

const SECURITY_LIST = Object.keys(SECURITY_ACTIONS);
const select = (sql, replacements) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });

/** 'AAAA-MM-DD HH:MM' en la zona horaria de la empresa (se ordena bien como texto). */
function localStamp(instant, timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(instant))
      .map((p) => [p.type, p.value])
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

/** Instantes del período como texto UTC (las consultas crudas no convierten un Date a la zona de la base). */
function periodOf(filters, timezone) {
  const utc = (date) => date.toISOString().slice(0, 19).replace('T', ' ');
  return { from: utc(startOfDayIn(filters.dateFrom, timezone)), to: utc(startOfDayIn(addDays(filters.dateTo, 1), timezone)) };
}

async function run(companyId, filters, { timezone }) {
  const period = periodOf(filters, timezone);
  const replacements = { companyId, ...period, userId: filters.userId ?? null, security: SECURITY_LIST };
  const where = `a.company_id = :companyId AND a.created_at >= :from AND a.created_at < :to${filters.userId ? ' AND a.user_id = :userId' : ''}`;
  const notes = [
    'Período por día en la zona horaria de la empresa. No incluye valores anteriores ni nuevos: el detalle de cada cambio está en Configuración → Auditoría.',
    'Eventos de seguridad: inicios y cierres de sesión, intentos fallidos, bloqueos, cambios y restablecimientos de contraseña y sesiones reutilizadas.',
  ];

  if (filters.groupBy === 'action') {
    const rows = await select(
      `SELECT a.action, a.entity_type AS entityType, COUNT(*) AS events, COUNT(DISTINCT a.user_id) AS users, MAX(a.created_at) AS lastAt
         FROM audit_logs a WHERE ${where}
        GROUP BY a.action, a.entity_type
        ORDER BY events DESC, a.action ASC`,
      replacements
    );
    return {
      columns: [
        { key: 'group', label: 'Acción', type: 'text' },
        { key: 'module', label: 'Módulo', type: 'text' },
        { key: 'events', label: 'Veces', type: 'number' },
        { key: 'users', label: 'Usuarios', type: 'number' },
        { key: 'lastAt', label: 'Última vez', type: 'text' },
      ],
      rows: rows.map((r) => ({
        id: `${r.action}:${r.entityType}`,
        group: describeAction(r.action, r.entityType),
        module: entityLabel(r.entityType),
        events: Number(r.events),
        users: Number(r.users),
        lastAt: localStamp(r.lastAt, timezone),
      })),
      totals: { group: 'Total', events: rows.reduce((n, r) => n + Number(r.events), 0) },
      notes,
    };
  }

  if (filters.groupBy === 'entry') {
    const rows = await select(
      `SELECT a.id, a.created_at AS createdAt, a.action, a.entity_type AS entityType, a.entity_id AS entityId, a.ip, u.full_name AS userName
         FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
        WHERE ${where}
        ORDER BY a.seq DESC`,
      replacements
    );
    return {
      columns: [
        { key: 'when', label: 'Fecha y hora', type: 'text' },
        { key: 'user', label: 'Usuario', type: 'text' },
        { key: 'group', label: 'Acción', type: 'text' },
        { key: 'module', label: 'Módulo', type: 'text' },
        { key: 'entityId', label: 'Registro', type: 'text' },
        { key: 'ip', label: 'IP', type: 'text' },
      ],
      rows: rows.map((r) => ({
        id: r.id,
        when: localStamp(r.createdAt, timezone),
        user: r.userName ?? 'El sistema',
        group: describeAction(r.action, r.entityType),
        module: entityLabel(r.entityType),
        entityId: r.entityId,
        ip: r.ip,
      })),
      totals: { when: 'Total', user: `${rows.length} eventos` },
      notes,
    };
  }

  // Por usuario (por defecto): cuánto hizo cada uno y cuántos eventos de seguridad tuvo.
  const rows = await select(
    `SELECT a.user_id AS userId, u.full_name AS userName, COUNT(*) AS events,
            SUM(CASE WHEN a.action IN (:security) THEN 1 ELSE 0 END) AS securityEvents,
            SUM(CASE WHEN a.action IN ('auth.login_failed', 'auth.login_blocked', 'auth.login_denied') THEN 1 ELSE 0 END) AS failedLogins,
            SUM(CASE WHEN a.action = 'auth.login_succeeded' THEN 1 ELSE 0 END) AS logins,
            MAX(a.created_at) AS lastAt
       FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
      WHERE ${where}
      GROUP BY a.user_id, u.full_name
      ORDER BY events DESC, userName ASC`,
    replacements
  );
  const shaped = rows.map((r) => ({
    id: r.userId,
    group: r.userName ?? 'El sistema',
    events: Number(r.events),
    changes: Number(r.events) - Number(r.securityEvents),
    logins: Number(r.logins),
    failedLogins: Number(r.failedLogins),
    lastAt: localStamp(r.lastAt, timezone),
  }));
  const sum = (key) => shaped.reduce((n, r) => n + r[key], 0);
  return {
    columns: [
      { key: 'group', label: 'Usuario', type: 'text' },
      { key: 'events', label: 'Eventos', type: 'number' },
      { key: 'changes', label: 'Cambios de datos', type: 'number' },
      { key: 'logins', label: 'Inicios de sesión', type: 'number' },
      { key: 'failedLogins', label: 'Intentos fallidos', type: 'number' },
      { key: 'lastAt', label: 'Última actividad', type: 'text' },
    ],
    rows: shaped,
    totals: { group: 'Total', events: sum('events'), changes: sum('changes'), logins: sum('logins'), failedLogins: sum('failedLogins') },
    notes,
  };
}

const auditLog = {
  key: 'audit-log',
  title: 'Auditoría',
  description: 'Quién hizo qué y cuándo: actividad por usuario, por acción o evento por evento, con los eventos de seguridad.',
  category: 'control',
  permission: ['audit.read'],
  filters: ['dateFrom', 'dateTo', 'userId', 'groupBy'],
  groupBy: {
    default: 'user',
    options: [
      { value: 'user', label: 'Usuario' },
      { value: 'action', label: 'Acción' },
      { value: 'entry', label: 'Evento' },
    ],
  },
  run,
};

module.exports = { auditLog, localStamp };
