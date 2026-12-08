'use strict';

/**
 * Exige un access token válido (cabecera Authorization: Bearer <token>).
 *
 * En cada petición:
 * 1. Verifica firma, emisor, audiencia y expiración del JWT.
 * 2. Carga el usuario desde la base (estado actual, no el del token).
 * 3. Rechaza tokens emitidos antes del último cambio de contraseña.
 * 4. Si el usuario debe cambiar su contraseña, solo deja pasar las rutas
 *    marcadas con `allowPendingPasswordChange`.
 *
 * Deja en req.auth: { userId, companyId, user }.
 * company_id se toma SIEMPRE de aquí, nunca del body ni de la URL.
 */
const AppError = require('../utils/AppError');
const { User } = require('../api/models');
const { verifyAccessToken } = require('../services/token.service');
const { assertUserCanAccess } = require('../services/auth.service');

function extractBearer(req) {
  const header = req.get('authorization') || '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) return null;
  return token.trim();
}

function authenticate({ allowPendingPasswordChange = false } = {}) {
  return async function authenticateMiddleware(req, res, next) {
    const token = extractBearer(req);
    if (!token) return next(new AppError('Debes iniciar sesión', 401, 'UNAUTHORIZED'));

    const payload = verifyAccessToken(token);

    const user = await User.findByPk(payload.sub, { include: ['company'] });
    if (!user) return next(new AppError('Debes iniciar sesión', 401, 'UNAUTHORIZED'));
    assertUserCanAccess(user);

    if (user.companyId !== payload.cid) {
      return next(new AppError('Token de acceso inválido', 401, 'TOKEN_INVALID'));
    }

    if (user.passwordChangedAt) {
      const changedAtSeconds = Math.floor(user.passwordChangedAt.getTime() / 1000);
      if (payload.iat < changedAtSeconds) {
        return next(new AppError('La sesión se cerró porque la contraseña cambió', 401, 'TOKEN_REVOKED'));
      }
    }

    if (user.mustChangePassword && !allowPendingPasswordChange) {
      return next(
        new AppError('Debes cambiar tu contraseña antes de continuar', 403, 'PASSWORD_CHANGE_REQUIRED')
      );
    }

    req.auth = { userId: user.id, companyId: user.companyId, user };
    return next();
  };
}

module.exports = authenticate;
