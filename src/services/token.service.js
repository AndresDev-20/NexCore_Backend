'use strict';

/**
 * Emisión y verificación de tokens.
 *
 * - Access token: JWT firmado (HS256), vida corta. Solo lleva el id del
 *   usuario y de su empresa: los permisos se leen de la base en cada petición
 *   para que un cambio de rol tenga efecto inmediato.
 * - Refresh token: 48 bytes aleatorios. Al cliente se le entrega el valor; en
 *   la base solo se guarda su hash SHA-256.
 */
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const config = require('../config/env');
const AppError = require('../utils/AppError');

const { auth } = config;

function signAccessToken(user) {
  const token = jwt.sign({ cid: user.companyId, typ: 'access' }, auth.jwtSecret, {
    algorithm: 'HS256',
    subject: user.id,
    issuer: auth.jwtIssuer,
    audience: auth.jwtAudience,
    expiresIn: auth.accessTokenTtl,
  });
  const { exp } = jwt.decode(token);
  return { accessToken: token, expiresAt: new Date(exp * 1000).toISOString() };
}

/** Devuelve el payload o lanza 401 con un código que el frontend entiende. */
function verifyAccessToken(token) {
  try {
    const payload = jwt.verify(token, auth.jwtSecret, {
      algorithms: ['HS256'],
      issuer: auth.jwtIssuer,
      audience: auth.jwtAudience,
    });
    if (payload.typ !== 'access') throw new Error('typ');
    return payload;
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      throw new AppError('La sesión expiró', 401, 'TOKEN_EXPIRED');
    }
    throw new AppError('Token de acceso inválido', 401, 'TOKEN_INVALID');
  }
}

function generateRefreshToken() {
  return crypto.randomBytes(48).toString('base64url');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function refreshExpiryDate(from = new Date()) {
  return new Date(from.getTime() + auth.refreshTokenDays * 24 * 60 * 60 * 1000);
}

/** Opciones de la cookie del refresh token. */
function refreshCookieOptions() {
  return {
    httpOnly: true, // JavaScript del navegador no puede leerla (protege contra XSS)
    secure: config.isProduction, // solo HTTPS en producción
    sameSite: 'strict', // no se envía desde otros sitios (protege contra CSRF)
    path: `${config.app.apiPrefix}/auth`, // solo viaja a las rutas de autenticación
    maxAge: auth.refreshTokenDays * 24 * 60 * 60 * 1000,
  };
}

module.exports = {
  signAccessToken,
  verifyAccessToken,
  generateRefreshToken,
  hashToken,
  refreshExpiryDate,
  refreshCookieOptions,
};
