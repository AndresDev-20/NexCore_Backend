'use strict';

const config = require('../config/env');
const authService = require('../services/auth.service');
const { refreshCookieOptions } = require('../services/token.service');
const { sendSuccess, sendNoContent } = require('../utils/response');

const COOKIE = config.auth.refreshCookieName;

function requestContext(req) {
  return { ip: req.ip, userAgent: req.get('user-agent') };
}

function setRefreshCookie(res, token) {
  res.cookie(COOKIE, token, refreshCookieOptions());
}

function clearRefreshCookie(res) {
  const { maxAge, ...options } = refreshCookieOptions();
  res.clearCookie(COOKIE, options);
}

/** El refresh token viaja solo en la cookie httpOnly, nunca en el JSON. */
function sessionResponse(res, result, statusCode = 200) {
  setRefreshCookie(res, result.refreshToken);
  return sendSuccess(
    res,
    {
      accessToken: result.accessToken,
      accessTokenExpiresAt: result.accessTokenExpiresAt,
      user: result.user,
    },
    { statusCode }
  );
}

/** POST /auth/login */
async function login(req, res) {
  const result = await authService.login(req.validated, requestContext(req));
  return sessionResponse(res, result);
}

/** POST /auth/refresh */
async function refresh(req, res) {
  try {
    const result = await authService.refresh(req.cookies?.[COOKIE], requestContext(req));
    return sessionResponse(res, result);
  } catch (error) {
    // Una sesión inválida no debe quedar en el navegador; una rotación concurrente sí.
    if (error.code !== 'REFRESH_TOKEN_ROTATED') clearRefreshCookie(res);
    throw error;
  }
}

/** POST /auth/logout */
async function logout(req, res) {
  await authService.logout(req.cookies?.[COOKIE], requestContext(req));
  clearRefreshCookie(res);
  return sendNoContent(res);
}

/** GET /auth/me */
async function me(req, res) {
  return sendSuccess(res, await authService.getProfile(req.auth.userId));
}

/** POST /auth/change-password */
async function changePassword(req, res) {
  const result = await authService.changePassword(
    req.auth.userId,
    req.validated,
    requestContext(req)
  );
  return sessionResponse(res, result);
}

module.exports = { login, refresh, logout, me, changePassword };
