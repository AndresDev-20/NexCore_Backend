'use strict';

/**
 * Reglas de negocio de autenticación.
 *
 *   login           → valida credenciales, aplica bloqueo por intentos y abre sesión.
 *   refresh         → rota el refresh token y emite un access token nuevo.
 *   logout          → revoca la sesión actual.
 *   changePassword  → cambia la contraseña y cierra las demás sesiones.
 *   getProfile      → datos del usuario + empresa + roles + permisos.
 *
 * Eventos de seguridad en la auditoría (Fase 29, tarea 29.1), con entidad
 * 'user' y el usuario afectado: auth.login_succeeded, auth.login_failed (con el
 * número de intento), auth.account_locked, auth.login_blocked (intento con la
 * cuenta bloqueada), auth.login_denied (usuario o empresa desactivados),
 * auth.logout, auth.password_changed y auth.session_reuse_detected (un refresh
 * token ya usado volvió a aparecer: posible robo; se cierra toda la familia).
 * Un usuario que no existe no se registra: no tiene empresa a la cual asociarlo.
 * Las renovaciones normales de sesión no se registran (ocurren cada 15 minutos).
 */
const crypto = require('node:crypto');
const bcrypt = require('bcrypt');
const { Op } = require('sequelize');
const config = require('../config/env');
const AppError = require('../utils/AppError');
const { sequelize, User, Company, RefreshToken } = require('../api/models');
const tokenService = require('./token.service');
const { getUserAccess } = require('./access.service');
const audit = require('./audit.service');

const { auth } = config;

// Si un token recién rotado se vuelve a usar dentro de este margen se asume una
// carrera legítima (dos pestañas refrescando a la vez) y no un robo.
const ROTATION_GRACE_MS = 10_000;

// Hash de relleno: el login tarda lo mismo exista o no el usuario, así no se
// puede averiguar qué usuarios existen midiendo el tiempo de respuesta.
const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), auth.bcryptRounds);

const invalidCredentials = () =>
  new AppError('Usuario o contraseña incorrectos', 401, 'INVALID_CREDENTIALS');

/**
 * Registra un evento de seguridad del usuario. Un fallo al escribirlo no debe
 * impedir iniciar o cerrar sesión: se informa en el log del servidor.
 */
async function securityEvent(user, action, context = {}, newValues = null) {
  try {
    await audit.record({
      companyId: user.companyId,
      userId: user.id,
      ip: context.ip,
      userAgent: context.userAgent,
      action,
      entityType: 'user',
      entityId: user.id,
      newValues,
    });
  } catch (error) {
    console.error(`[auditoría] No se pudo registrar ${action} de ${user.id}: ${error.message}`);
  }
}

/* ------------------------------------------------------------------ */
/* Perfil                                                              */
/* ------------------------------------------------------------------ */

async function buildProfile(user) {
  const company = user.company ?? (await Company.findByPk(user.companyId));
  const access = await getUserAccess(user.id);

  return {
    id: user.id,
    fullName: user.fullName,
    username: user.username,
    email: user.email,
    mustChangePassword: user.mustChangePassword,
    lastLoginAt: user.lastLoginAt,
    company: {
      id: company.id,
      name: company.name,
      slug: company.slug,
      baseCurrency: company.baseCurrency,
      timezone: company.timezone,
    },
    roles: access.roles,
    permissions: access.permissions,
  };
}

async function getProfile(userId) {
  const user = await User.findByPk(userId, { include: ['company'] });
  if (!user) throw AppError.unauthorized();
  return buildProfile(user);
}

/* ------------------------------------------------------------------ */
/* Sesiones (refresh tokens)                                           */
/* ------------------------------------------------------------------ */

async function createSession(user, context, { familyId, transaction } = {}) {
  const refreshToken = tokenService.generateRefreshToken();
  const record = await RefreshToken.create(
    {
      userId: user.id,
      familyId: familyId ?? crypto.randomUUID(),
      tokenHash: tokenService.hashToken(refreshToken),
      expiresAt: tokenService.refreshExpiryDate(),
      createdByIp: context.ip?.slice(0, 45) ?? null,
      userAgent: context.userAgent?.slice(0, 255) ?? null,
    },
    { transaction }
  );
  return { refreshToken, record, ...tokenService.signAccessToken(user) };
}

async function revokeFamily(familyId, reason, transaction) {
  await RefreshToken.update(
    { revokedAt: new Date(), revokedReason: reason },
    { where: { familyId, revokedAt: null }, transaction }
  );
}

async function revokeAllUserSessions(userId, reason, { exceptFamilyId, transaction } = {}) {
  const where = { userId, revokedAt: null };
  if (exceptFamilyId) where.familyId = { [Op.ne]: exceptFamilyId };
  await RefreshToken.update({ revokedAt: new Date(), revokedReason: reason }, { where, transaction });
}

/** Verifica que el usuario y su empresa pueden usar el sistema. */
function assertUserCanAccess(user) {
  if (!user || user.deletedAt) throw AppError.unauthorized();
  if (user.status !== 'active') {
    throw new AppError('Tu usuario está desactivado. Contacta al administrador.', 403, 'ACCOUNT_DISABLED');
  }
  if (user.company && user.company.status !== 'active') {
    throw new AppError('La empresa está suspendida. Contacta al administrador.', 403, 'COMPANY_SUSPENDED');
  }
}

/* ------------------------------------------------------------------ */
/* Login                                                               */
/* ------------------------------------------------------------------ */

/**
 * Espera hasta que pasen `minMs` desde `startedAt` (Fase 30): los fallos de
 * inicio de sesión tardan lo mismo exista o no el usuario.
 */
async function padFailure(startedAt, minMs = auth.failedLoginMinMs) {
  const remaining = minMs - (Date.now() - startedAt);
  if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
}

async function login({ identifier, password }, context) {
  const startedAt = Date.now();
  try {
    return await attemptLogin({ identifier, password }, context);
  } catch (error) {
    if (error.code === 'INVALID_CREDENTIALS') await padFailure(startedAt);
    throw error;
  }
}

async function attemptLogin({ identifier, password }, context) {
  const normalized = String(identifier).trim().toLowerCase();

  const user = await User.scope('withPassword').findOne({
    where: { [Op.or]: [{ username: normalized }, { email: normalized }] },
    include: ['company'],
  });

  if (!user) {
    await bcrypt.compare(password, DUMMY_HASH);
    throw invalidCredentials();
  }

  if (user.lockedUntil && user.lockedUntil > new Date()) {
    const minutes = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60000);
    await securityEvent(user, 'auth.login_blocked', context, { lockedUntil: user.lockedUntil.toISOString() });
    throw new AppError(
      `Cuenta bloqueada temporalmente por varios intentos fallidos. Intenta de nuevo en ${minutes} min.`,
      423,
      'ACCOUNT_LOCKED'
    );
  }

  const passwordOk = await bcrypt.compare(password, user.passwordHash);

  if (!passwordOk) {
    const attempts = user.failedLoginAttempts + 1;
    if (attempts >= auth.maxFailedAttempts) {
      const lockedUntil = new Date(Date.now() + auth.lockMinutes * 60 * 1000);
      await user.update({ failedLoginAttempts: 0, lockedUntil });
      await securityEvent(user, 'auth.login_failed', context, { attempt: attempts });
      await securityEvent(user, 'auth.account_locked', context, { attempts, lockedUntil: lockedUntil.toISOString() });
    } else {
      await user.update({ failedLoginAttempts: attempts });
      await securityEvent(user, 'auth.login_failed', context, { attempt: attempts });
    }
    throw invalidCredentials();
  }

  // La contraseña es correcta: solo ahora se revela si la cuenta está desactivada.
  try {
    assertUserCanAccess(user);
  } catch (error) {
    await securityEvent(user, 'auth.login_denied', context, { reason: error.code ?? 'UNAUTHORIZED' });
    throw error;
  }

  const session = await sequelize.transaction(async (transaction) => {
    await user.update(
      { failedLoginAttempts: 0, lockedUntil: null, lastLoginAt: new Date() },
      { transaction }
    );
    return createSession(user, context, { transaction });
  });
  await securityEvent(user, 'auth.login_succeeded', context);

  return {
    accessToken: session.accessToken,
    accessTokenExpiresAt: session.expiresAt,
    refreshToken: session.refreshToken,
    user: await buildProfile(user),
  };
}

/* ------------------------------------------------------------------ */
/* Refresh con rotación                                                */
/* ------------------------------------------------------------------ */

async function refresh(refreshToken, context) {
  if (!refreshToken) {
    throw new AppError('No hay una sesión activa', 401, 'REFRESH_TOKEN_MISSING');
  }

  const invalid = () => new AppError('La sesión no es válida. Inicia sesión de nuevo.', 401, 'REFRESH_TOKEN_INVALID');

  const result = await sequelize.transaction(async (transaction) => {
    // FOR UPDATE: dos peticiones simultáneas con el mismo token no pueden rotarlo dos veces.
    const current = await RefreshToken.findOne({
      where: { tokenHash: tokenService.hashToken(refreshToken) },
      lock: transaction.LOCK.UPDATE,
      transaction,
    });

    if (!current) throw invalid();

    if (current.revokedAt) {
      const recentlyRotated =
        current.revokedReason === 'rotated' &&
        Date.now() - current.revokedAt.getTime() < ROTATION_GRACE_MS;

      if (recentlyRotated) {
        throw new AppError('La sesión ya se renovó. Reintenta la solicitud.', 401, 'REFRESH_TOKEN_ROTATED');
      }
      // Reutilización de un token viejo: posible robo. Se cierra toda la familia.
      await revokeFamily(current.familyId, 'reuse_detected', transaction);
      return { reuseDetected: true, userId: current.userId };
    }

    if (current.expiresAt <= new Date()) throw invalid();

    const user = await User.findByPk(current.userId, { include: ['company'], transaction });
    assertUserCanAccess(user);

    const session = await createSession(user, context, { familyId: current.familyId, transaction });
    await current.update(
      { revokedAt: new Date(), revokedReason: 'rotated', replacedById: session.record.id },
      { transaction }
    );

    return { user, session };
  });

  // Fuera de la transacción para que la revocación de la familia quede guardada.
  if (result.reuseDetected) {
    const user = await User.findByPk(result.userId, { attributes: ['id', 'companyId'], paranoid: false });
    if (user) await securityEvent(user, 'auth.session_reuse_detected', context);
    throw invalid();
  }

  return {
    accessToken: result.session.accessToken,
    accessTokenExpiresAt: result.session.expiresAt,
    refreshToken: result.session.refreshToken,
    user: await buildProfile(result.user),
  };
}

/* ------------------------------------------------------------------ */
/* Logout                                                              */
/* ------------------------------------------------------------------ */

async function logout(refreshToken, context = {}) {
  if (!refreshToken) return;
  const current = await RefreshToken.findOne({
    where: { tokenHash: tokenService.hashToken(refreshToken) },
  });
  if (!current) return;
  const wasActive = !current.revokedAt;
  await revokeFamily(current.familyId, 'logout');
  if (wasActive) {
    const user = await User.findByPk(current.userId, { attributes: ['id', 'companyId'], paranoid: false });
    if (user) await securityEvent(user, 'auth.logout', context);
  }
}

/* ------------------------------------------------------------------ */
/* Cambio de contraseña                                                */
/* ------------------------------------------------------------------ */

async function changePassword(userId, { currentPassword, newPassword }, context) {
  const user = await User.scope('withPassword').findByPk(userId, { include: ['company'] });
  assertUserCanAccess(user);

  const currentOk = await bcrypt.compare(currentPassword, user.passwordHash);
  if (!currentOk) {
    throw AppError.validation([
      { field: 'currentPassword', location: 'body', message: 'La contraseña actual no es correcta' },
    ]);
  }

  if (await bcrypt.compare(newPassword, user.passwordHash)) {
    throw AppError.validation([
      { field: 'newPassword', location: 'body', message: 'La nueva contraseña debe ser diferente de la actual' },
    ]);
  }

  const passwordHash = await bcrypt.hash(newPassword, auth.bcryptRounds);

  const session = await sequelize.transaction(async (transaction) => {
    await user.update(
      { passwordHash, passwordChangedAt: new Date(), mustChangePassword: false },
      { transaction }
    );
    // Cierra TODAS las sesiones (incluida la actual) y abre una nueva para este dispositivo.
    await revokeAllUserSessions(user.id, 'password_changed', { transaction });
    return createSession(user, context, { transaction });
  });
  await securityEvent(user, 'auth.password_changed', context);

  return {
    accessToken: session.accessToken,
    accessTokenExpiresAt: session.expiresAt,
    refreshToken: session.refreshToken,
    user: await buildProfile(user),
  };
}

module.exports = {
  login,
  padFailure,
  refresh,
  logout,
  changePassword,
  getProfile,
  assertUserCanAccess,
};
