'use strict';

/**
 * Auditoría de operaciones críticas.
 *
 *   const changes = diffValues(before, after);
 *   if (changes) await audit.record({ ...actor, action: 'company.updated',
 *     entityType: 'company', entityId: id, ...changes }, transaction);
 *
 * - Se escribe dentro de la MISMA transacción que el cambio: o quedan ambos o ninguno.
 * - Solo guarda los campos que cambiaron.
 * - Nunca guarda secretos (contraseñas, hashes, tokens).
 */
const { Op } = require('sequelize');
const { sequelize, AuditLog, Company, User } = require('../api/models');
const { tenantWhere } = require('../utils/tenant');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { addDays, startOfDayIn } = require('../utils/dates');

const SENSITIVE_FIELDS = new Set(['passwordHash', 'password', 'tokenHash', 'refreshToken', 'accessToken']);

function normalize(value) {
  if (value instanceof Date) return value.toISOString();
  return value === undefined ? null : value;
}

/**
 * Compara dos objetos planos y devuelve { oldValues, newValues } solo con lo que
 * cambió, o null si no hubo cambios.
 */
function diffValues(before, after, fields = Object.keys(after)) {
  const oldValues = {};
  const newValues = {};
  for (const field of fields) {
    if (SENSITIVE_FIELDS.has(field)) continue;
    const previous = normalize(before?.[field]);
    const next = normalize(after?.[field]);
    if (JSON.stringify(previous) !== JSON.stringify(next)) {
      oldValues[field] = previous;
      newValues[field] = next;
    }
  }
  return Object.keys(newValues).length > 0 ? { oldValues, newValues } : null;
}

function redact(values) {
  if (!values) return null;
  return Object.fromEntries(Object.entries(values).filter(([key]) => !SENSITIVE_FIELDS.has(key)));
}

/**
 * Registra una acción. `actor` = { companyId, userId, ip, userAgent }.
 */
async function record(
  { companyId, userId, ip, userAgent, action, entityType, entityId, oldValues, newValues },
  transaction
) {
  return AuditLog.create(
    {
      companyId,
      userId: userId ?? null,
      action,
      entityType,
      entityId: entityId ? String(entityId) : null,
      oldValues: redact(oldValues),
      newValues: redact(newValues),
      ip: ip?.slice(0, 45) ?? null,
      userAgent: userAgent?.slice(0, 255) ?? null,
    },
    { transaction }
  );
}

/** Datos del actor a partir de la petición autenticada. */
function actorFromRequest(req) {
  return {
    companyId: req.auth.companyId,
    userId: req.auth.userId,
    ip: req.ip,
    userAgent: req.get('user-agent'),
  };
}

/** Valor que reemplaza un dato que el lector no tiene permiso de ver. */
const HIDDEN_VALUE = '•••';

/** Campos cuyo valor depende de un permiso adicional para verse en la auditoría. */
const PERMISSION_GATED_FIELDS = { hourlyCost: 'team.costs', costAmount: 'team.costs', developmentPrice: 'projects.financial', contractPrice: 'infrastructure.financial' };

function maskValues(values, hiddenFields) {
  if (!values || hiddenFields.length === 0) return values;
  const masked = { ...values };
  for (const field of hiddenFields) {
    if (field in masked && masked[field] !== null) masked[field] = HIDDEN_VALUE;
  }
  return masked;
}

/**
 * Consulta paginada del registro de la empresa, del más reciente al más antiguo.
 * `canSee(permiso)` decide qué campos protegidos (p. ej. el costo por hora)
 * se muestran; los demás aparecen como '•••'.
 */
/** Eventos de seguridad: los de autenticación y el restablecimiento de contraseñas por un administrador (29.1). */
const SECURITY_ACTIONS = { [Op.or]: [{ [Op.like]: 'auth.%' }, { [Op.eq]: 'user.password_reset' }] };

/**
 * Condición de la consulta (29.1): tipo o tipos de registro, registro, usuario,
 * acción, categoría (security | data) y días de la empresa (from/to inclusive,
 * en su zona horaria).
 */
async function whereOf(companyId, filters) {
  const where = tenantWhere(companyId);
  const types = filters.entityTypes ?? (filters.entityType ? [filters.entityType] : null);
  if (types?.length) where.entityType = types.length === 1 ? types[0] : { [Op.in]: types };
  if (filters.entityId) where.entityId = filters.entityId;
  if (filters.userId) where.userId = filters.userId;
  if (filters.action) where.action = filters.action;
  if (filters.category === 'security') where.action = filters.action ?? SECURITY_ACTIONS;
  if (filters.category === 'data' && !filters.action) where.action = { [Op.notLike]: 'auth.%', [Op.ne]: 'user.password_reset' };
  if (filters.from || filters.to) {
    const { timezone } = await Company.findByPk(companyId, { attributes: ['timezone'] });
    where.createdAt = {};
    if (filters.from) where.createdAt[Op.gte] = startOfDayIn(String(filters.from).slice(0, 10), timezone);
    // «Hasta» incluye todo ese día: menor que el inicio del día siguiente.
    if (filters.to) where.createdAt[Op.lt] = startOfDayIn(addDays(String(filters.to).slice(0, 10), 1), timezone);
  }
  return where;
}

/**
 * Registros cuyo contenido completo depende de un permiso (Fase 31): sin él se
 * ve que hubo un cambio, pero todos sus valores quedan ocultos.
 */
const PRIVATE_ENTITY_TYPES = {
  owner_withdrawal: 'finance.personal',
  // Fase 34: NexCoffe es la inversión personal del dueño.
  coffee_lot: 'coffee.read',
  coffee_investment: 'coffee.read',
  coffee_care_plan: 'coffee.read',
  coffee_picker: 'coffee.read',
  coffee_picking_price: 'coffee.read',
  coffee_weighing: 'coffee.read',
  coffee_payroll: 'coffee.read',
  coffee_dry_batch: 'coffee.read',
  coffee_sale: 'coffee.read',
};

const allKeys = (values) => (values && typeof values === 'object' ? Object.keys(values) : []);

const shapeRow = (hiddenFields, canSee = () => true) => (row) => {
  const privatePermission = PRIVATE_ENTITY_TYPES[row.entityType];
  const hidden = privatePermission && !canSee(privatePermission) ? [...new Set([...allKeys(row.oldValues), ...allKeys(row.newValues)])] : hiddenFields;
  return {
    id: row.id,
    action: row.action,
    entityType: row.entityType,
    entityId: row.entityId,
    oldValues: maskValues(row.oldValues, hidden),
    newValues: maskValues(row.newValues, hidden),
    user: row.user ? { id: row.user.id, fullName: row.user.fullName, username: row.user.username } : null,
    ip: row.ip,
    createdAt: row.createdAt,
  };
};

const hiddenFieldsFor = (canSee) =>
  Object.entries(PERMISSION_GATED_FIELDS)
    .filter(([, permission]) => !canSee(permission))
    .map(([field]) => field);

async function list(companyId, filters = {}, { canSee = () => true } = {}) {
  const hiddenFields = hiddenFieldsFor(canSee);
  const { page, limit, offset } = getPagination(filters);

  const { rows, count } = await AuditLog.findAndCountAll({
    where: await whereOf(companyId, filters),
    include: [{ model: User, as: 'user', attributes: ['id', 'fullName', 'username'], paranoid: false }],
    // seq garantiza el orden real de inserción aunque coincida el instante.
    order: [[sequelize.col('AuditLog.seq'), 'DESC']],
    limit,
    offset,
  });

  return { rows: rows.map(shapeRow(hiddenFields, canSee)), meta: buildPaginationMeta({ total: count, page, limit }) };
}

/** Cuántos cambios de un registro se devuelven en su historial (los más recientes). */
const HISTORY_LIMIT = 200;

/**
 * Historial de cambios de un registro (29.1), del más reciente al más antiguo,
 * con los mismos campos ocultos que la consulta general. Quién puede verlo lo
 * decide el router (audit.read o el permiso de lectura de su módulo).
 */
async function history(companyId, entityType, entityId, { canSee = () => true } = {}) {
  const rows = await AuditLog.findAll({
    where: tenantWhere(companyId, { entityType, entityId: String(entityId) }),
    include: [{ model: User, as: 'user', attributes: ['id', 'fullName', 'username'], paranoid: false }],
    order: [[sequelize.col('AuditLog.seq'), 'DESC']],
    limit: HISTORY_LIMIT + 1,
  });
  return {
    entityType,
    entityId: String(entityId),
    truncated: rows.length > HISTORY_LIMIT,
    rows: rows.slice(0, HISTORY_LIMIT).map(shapeRow(hiddenFieldsFor(canSee), canSee)),
  };
}

module.exports = { record, diffValues, actorFromRequest, list, history, whereOf, SENSITIVE_FIELDS, HIDDEN_VALUE, HISTORY_LIMIT, PRIVATE_ENTITY_TYPES };
