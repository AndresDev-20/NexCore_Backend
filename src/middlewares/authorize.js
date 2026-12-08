'use strict';

/**
 * Exige permisos. Siempre va DESPUÉS de authenticate():
 *
 *   router.get('/', authenticate(), authorize('finance.read'), controller.list);
 *   router.post('/:id/approve', authenticate(), authorize('finance.read', 'finance.approve'), ...);
 *   router.get('/summary', authenticate(), authorizeAny('reports.read', 'reports.financial'), ...);
 *
 * - authorize(...keys)    → el usuario debe tener TODOS los permisos.
 * - authorizeAny(...keys) → basta con UNO.
 * - El superadministrador siempre pasa.
 *
 * Los permisos se leen de la base una sola vez por petición y quedan en
 * req.auth.access para que servicios y controladores los reutilicen
 * (p. ej. para ocultar importes si falta 'projects.financial').
 */
const AppError = require('../utils/AppError');
const { getUserAccess } = require('../services/access.service');

async function loadAccess(req) {
  if (!req.auth) throw new Error('authorize() requiere authenticate() antes en la ruta');
  if (!req.auth.access) {
    const access = await getUserAccess(req.auth.userId);
    req.auth.access = { ...access, permissionSet: new Set(access.permissions) };
  }
  return req.auth.access;
}

function buildMiddleware(keys, mode) {
  if (keys.length === 0) throw new Error('authorize() necesita al menos un permiso');

  const middleware = async function authorizeMiddleware(req, res, next) {
    const access = await loadAccess(req);
    if (access.isSuperadmin) return next();

    const check = (key) => access.permissionSet.has(key);
    const allowed = mode === 'all' ? keys.every(check) : keys.some(check);

    if (!allowed) return next(AppError.forbidden());
    return next();
  };
  // Para el inventario de rutas (tests/route-security.test.js): qué permisos exige.
  middleware.permissions = Object.freeze([...keys]);
  middleware.mode = mode;
  return middleware;
}

const authorize = (...keys) => buildMiddleware(keys, 'all');
const authorizeAny = (...keys) => buildMiddleware(keys, 'any');

/** Para usar dentro de servicios/controladores: ¿tiene este permiso? */
async function hasPermission(req, key) {
  const access = await loadAccess(req);
  return access.isSuperadmin || access.permissionSet.has(key);
}

/**
 * Solo carga los permisos en req.auth.access, sin exigir uno en particular:
 * para rutas donde el permiso necesario depende de la petición (lo decide el
 * controlador; p. ej. el historial de un registro según su módulo).
 */
async function withAccess(req, res, next) {
  await loadAccess(req);
  return next();
}

module.exports = { authorize, authorizeAny, hasPermission, withAccess };
