'use strict';

/**
 * Certificados HTTPS de los dominios (Fase 29, tarea 29.5).
 *
 * - Cada 12 horas NexCore se conecta al puerto 443 de cada dominio activo y
 *   lee su certificado: vencimiento, emisor y si es de confianza. Lee el
 *   certificado aunque esté vencido o no sea de confianza (para informarlo).
 * - Si el dominio no responde por HTTPS (p. ej. solo se usa para correo),
 *   queda el error y no se alerta.
 * - Alerta a quien tiene infrastructure.manage cuando faltan 14 días o menos
 *   y otra vez a los 3 días (y si ya venció), una vez por certificado: al
 *   renovarse cambia el vencimiento y las alertas empiezan de nuevo.
 */
const tls = require('node:tls');
const { Op } = require('sequelize');
const config = require('../config/env');
const AppError = require('../utils/AppError');
const { Domain } = require('../api/models');
const { findInCompany } = require('../utils/tenant');
const { blockedReason } = require('../utils/network-target');
const { networkError } = require('../utils/network-errors');
const notifications = require('./notification.service');
const M = require('../constants/monitoring');

const DAY_MS = 86_400_000;

/** Lee el certificado de host:port. Devuelve { validTo, issuer, trusted, error }. */
async function readCertificate(host, { port = 443 } = {}) {
  const blocked = await blockedReason(host, { allowPrivate: config.monitoring.allowPrivateTargets });
  if (blocked) return { validTo: null, issuer: null, trusted: null, error: blocked };
  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    const socket = tls.connect({ host, port, servername: host, rejectUnauthorized: false, timeout: M.CHECK_TIMEOUT_MS }, () => {
      const cert = socket.getPeerCertificate();
      if (!cert || !cert.valid_to) return done({ validTo: null, issuer: null, trusted: false, error: 'No presentó certificado' });
      const issuer = cert.issuer ? [cert.issuer.O, cert.issuer.CN].filter(Boolean).join(' · ') : null;
      return done({
        validTo: new Date(cert.valid_to),
        issuer: issuer?.slice(0, 200) ?? null,
        trusted: socket.authorized,
        error: socket.authorized ? null : `Certificado no confiable (${socket.authorizationError})`.slice(0, 300),
      });
    });
    socket.on('timeout', () => done({ validTo: null, issuer: null, trusted: null, error: `Sin respuesta en ${M.CHECK_TIMEOUT_MS / 1000} s` }));
    socket.on('error', (error) => done({ validTo: null, issuer: null, trusted: null, error: networkError(error).slice(0, 300) }));
  });
}

/** Días que faltan (negativo si venció), redondeando hacia abajo. */
const daysLeft = (validTo, now = new Date()) => Math.floor((validTo.getTime() - now.getTime()) / DAY_MS);

/** Umbral alcanzado: 'expired', 3, 14 o null. */
function alertBucket(days) {
  if (days < 0) return 'expired';
  const reached = M.SSL_ALERT_DAYS.filter((limit) => days <= limit);
  return reached.length ? Math.min(...reached) : null;
}

async function alertIfExpiring(domain, now) {
  if (!domain.sslValidTo) return false;
  const days = daysLeft(domain.sslValidTo, now);
  const bucket = alertBucket(days);
  if (bucket === null) return false;
  const users = await notifications.usersWithPermission(domain.companyId, 'infrastructure.manage');
  const created = await notifications.notify(domain.companyId, users, {
    type: 'monitoring.ssl_expiring',
    title: bucket === 'expired' ? `Certificado vencido: ${domain.name}` : `Certificado por vencer: ${domain.name}`,
    body:
      bucket === 'expired'
        ? `El certificado HTTPS venció hace ${Math.abs(days)} ${Math.abs(days) === 1 ? 'día' : 'días'}: los navegadores muestran el sitio como inseguro.`
        : `El certificado HTTPS vence en ${days} ${days === 1 ? 'día' : 'días'}${domain.sslIssuer ? ` (emisor: ${domain.sslIssuer})` : ''}. Revisa la renovación automática.`,
    linkType: 'domain',
    linkId: domain.id,
    dedupeKey: `domain:${domain.id}:ssl:${domain.sslValidTo.toISOString().slice(0, 10)}:${bucket}`,
  });
  return created > 0;
}

/** Revisa un dominio y guarda el resultado. Devuelve el dominio. */
async function checkDomain(domain, now = new Date()) {
  const result = await readCertificate(domain.name);
  await domain.update({ sslCheckedAt: now, sslValidTo: result.validTo, sslIssuer: result.issuer, sslTrusted: result.trusted, sslError: result.error });
  await alertIfExpiring(domain, now);
  return domain;
}

/** Dominios activos sin revisar en 12 horas (de todas las empresas). Devuelve { checked, expiring }. */
async function runDueChecks({ now = new Date(), limit = 200 } = {}) {
  const due = await Domain.findAll({
    where: { status: 'active', [Op.or]: [{ sslCheckedAt: null }, { sslCheckedAt: { [Op.lt]: new Date(now.getTime() - M.SSL_CHECK_HOURS * 3_600_000) } }] },
    order: [['sslCheckedAt', 'ASC']],
    limit,
  });
  const totals = { checked: 0, expiring: 0 };
  for (let i = 0; i < due.length; i += M.SITE_CHECK_CONCURRENCY) {
    const batch = due.slice(i, i + M.SITE_CHECK_CONCURRENCY);
    await Promise.all(batch.map((domain) => checkDomain(domain, now)));
    for (const domain of batch) {
      totals.checked += 1;
      if (domain.sslValidTo && daysLeft(domain.sslValidTo, now) <= Math.max(...M.SSL_ALERT_DAYS)) totals.expiring += 1;
    }
  }
  return totals;
}

/** Estado del certificado de un dominio para la API. */
function sslOf(domain, now = new Date()) {
  if (!domain.sslCheckedAt) return null;
  const days = domain.sslValidTo ? daysLeft(domain.sslValidTo, now) : null;
  let state = 'error';
  if (domain.sslValidTo) state = days < 0 ? 'expired' : !domain.sslTrusted ? 'untrusted' : days <= Math.max(...M.SSL_ALERT_DAYS) ? 'expiring' : 'ok';
  return { state, checkedAt: domain.sslCheckedAt, validTo: domain.sslValidTo, daysLeft: days, issuer: domain.sslIssuer, trusted: domain.sslTrusted, error: domain.sslError };
}

/** «Revisar ahora» de un dominio. 409 si se revisó hace menos de un minuto. */
async function checkNow(companyId, id) {
  const domain = await findInCompany(Domain, companyId, id, { notFoundMessage: 'Dominio no encontrado' });
  if (domain.sslCheckedAt && Date.now() - domain.sslCheckedAt < 60_000) {
    throw AppError.conflict('Se revisó hace menos de un minuto. Espera un momento.');
  }
  await checkDomain(domain);
  return { id: domain.id, name: domain.name, ssl: sslOf(domain) };
}

module.exports = { readCertificate, daysLeft, alertBucket, alertIfExpiring, checkDomain, runDueChecks, sslOf, checkNow };
