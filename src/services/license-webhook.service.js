'use strict';

/**
 * Webhooks de licencias (Fase 23, tarea 23.4). Contrato v1, sección 6.
 *
 * NexCore avisa al producto que una licencia cambió:
 *   POST {baseUrl}/api/nexcore/webhook
 *   X-NexCore-Timestamp: <segundos>
 *   X-NexCore-Signature: sha256=<HMAC-SHA256(secreto de la instalación, timestamp + "." + cuerpo)>
 *   { "event": "license.updated", "installationId": "…", "tenantRef": "…" }
 * El aviso no lleva el plan: el producto vuelve a pedir GET /licenses.
 *
 * Entrega (sin cola externa):
 * - `enqueue` crea la entrega en la MISMA transacción que el cambio de la
 *   licencia (si el cambio se revierte, no hay aviso) y, al confirmarse, la
 *   envía de inmediato en segundo plano.
 * - Si falla (sin respuesta 2xx en 5 s), se reintenta 3 veces: a 1, 5 y 15
 *   minutos (lo hace el proceso que corre cada minuto). Agotados → `failed`.
 * - Cada envío se "reserva" con un UPDATE atómico: dos procesos no envían la
 *   misma entrega a la vez.
 * - Si ya hay un aviso pendiente sin intentar para el mismo tenant, no se crea
 *   otro (el producto pedirá el estado más reciente de todos modos).
 * Si el aviso se pierde, el producto igual se entera en su renovación de cada 6 horas.
 */
const { createHmac } = require('node:crypto');
const { Op } = require('sequelize');
const config = require('../config/env');
const { sequelize, LicenseWebhookDelivery, ProductInstallation } = require('../api/models');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { findInCompany } = require('../utils/tenant');
const { decryptSecret } = require('./installation-credentials.service');
const AppError = require('../utils/AppError');
const { networkError } = require('../utils/network-errors');

const EVENT = 'license.updated';
const WEBHOOK_PATH = '/api/nexcore/webhook';
const TIMEOUT_MS = 5000;
/** Espera antes de cada reintento (3 reintentos → 4 intentos en total). */
const RETRY_DELAYS_MS = [60 * 1000, 5 * 60 * 1000, 15 * 60 * 1000];
const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
/** Reserva de una entrega mientras se envía (si el proceso muere, se retoma después). */
const LEASE_MS = 2 * 60 * 1000;

/** Firma del contrato: `sha256=` + HMAC-SHA256(secreto, `${timestamp}.${cuerpo}`) en hex. */
const signatureOf = (secret, timestamp, body) => `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;

/**
 * Registra un aviso para el tenant de una licencia, dentro de la transacción
 * del cambio. data: { companyId, installationId, licenseId, tenantRef }
 */
async function enqueue({ companyId, installationId, licenseId, tenantRef }, transaction) {
  const waiting = await LicenseWebhookDelivery.findOne({
    where: { installationId, tenantRef, status: 'pending', attempts: 0 },
    transaction,
  });
  if (!waiting) {
    await LicenseWebhookDelivery.create(
      { companyId, installationId, licenseId, tenantRef, event: EVENT, status: 'pending', attempts: 0, nextAttemptAt: new Date() },
      { transaction }
    );
  }
  // En pruebas el envío se dispara a mano (processPending), para que sea determinista.
  if (!config.isTest) transaction.afterCommit(() => setImmediate(() => processPending().catch(() => {})));
}

/** Envía una entrega reservada. Devuelve { ok, statusCode?, error? }. */
async function send(delivery, installation) {
  const body = JSON.stringify({ event: delivery.event, installationId: installation.id, tenantRef: delivery.tenantRef });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const secret = decryptSecret(installation.secretCiphertext);
  try {
    const response = await fetch(`${installation.baseUrl}${WEBHOOK_PATH}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'NexCore-Webhooks/1',
        'X-NexCore-Timestamp': timestamp,
        'X-NexCore-Signature': signatureOf(secret, timestamp, body),
      },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await response.body?.cancel?.().catch(() => {});
    return { ok: response.status >= 200 && response.status < 300, statusCode: response.status, error: response.ok ? null : `Respondió ${response.status}` };
  } catch (error) {
    return { ok: false, statusCode: null, error: error.name === 'TimeoutError' ? `Sin respuesta en ${TIMEOUT_MS / 1000} s` : networkError(error) };
  }
}

/**
 * Envía las entregas pendientes cuyo turno llegó. Devuelve { delivered, retried, failed }.
 * options: { now, limit }
 */
async function processPending({ now = new Date(), limit = 50 } = {}) {
  const totals = { delivered: 0, retried: 0, failed: 0 };
  const due = await LicenseWebhookDelivery.findAll({
    where: { status: 'pending', nextAttemptAt: { [Op.lte]: now } },
    order: [['nextAttemptAt', 'ASC']],
    limit,
  });
  for (const delivery of due) {
    // Reserva atómica: si otro proceso ya la tomó, se salta.
    const [claimed] = await LicenseWebhookDelivery.update(
      { nextAttemptAt: new Date(now.getTime() + LEASE_MS) },
      { where: { id: delivery.id, status: 'pending', nextAttemptAt: delivery.nextAttemptAt } }
    );
    if (claimed !== 1) continue;

    const installation = await ProductInstallation.findByPk(delivery.installationId);
    const attempts = delivery.attempts + 1;
    const attemptAt = new Date();
    if (!installation || installation.status !== 'active') {
      await delivery.update({ status: 'failed', attempts, lastAttemptAt: attemptAt, nextAttemptAt: null, lastError: 'La instalación está revocada' });
      totals.failed += 1;
      continue;
    }
    const result = await send(delivery, installation);
    if (result.ok) {
      await delivery.update({ status: 'delivered', attempts, lastAttemptAt: attemptAt, deliveredAt: attemptAt, nextAttemptAt: null, lastStatusCode: result.statusCode, lastError: null });
      totals.delivered += 1;
    } else if (attempts >= MAX_ATTEMPTS) {
      await delivery.update({ status: 'failed', attempts, lastAttemptAt: attemptAt, nextAttemptAt: null, lastStatusCode: result.statusCode, lastError: result.error?.slice(0, 300) });
      totals.failed += 1;
    } else {
      await delivery.update({
        attempts,
        lastAttemptAt: attemptAt,
        nextAttemptAt: new Date(attemptAt.getTime() + RETRY_DELAYS_MS[attempts - 1]),
        lastStatusCode: result.statusCode,
        lastError: result.error?.slice(0, 300),
      });
      totals.retried += 1;
    }
  }
  return totals;
}

const serialize = (d) => ({
  id: d.id,
  licenseId: d.licenseId,
  tenantRef: d.tenantRef,
  event: d.event,
  status: d.status,
  attempts: d.attempts,
  nextAttemptAt: d.nextAttemptAt,
  lastAttemptAt: d.lastAttemptAt,
  lastStatusCode: d.lastStatusCode,
  lastError: d.lastError,
  deliveredAt: d.deliveredAt,
  createdAt: d.createdAt,
});

/** Historial de avisos de una instalación (más reciente primero). Filtro: status. */
async function list(companyId, installationId, filters) {
  await findInCompany(ProductInstallation, companyId, installationId, { notFoundMessage: 'Instalación no encontrada' });
  const { page, limit, offset } = getPagination(filters);
  const where = { companyId, installationId };
  if (filters.status) where.status = filters.status;
  const { rows, count } = await LicenseWebhookDelivery.findAndCountAll({ where, order: [['createdAt', 'DESC']], limit, offset });
  return { rows: rows.map(serialize), meta: buildPaginationMeta({ total: count, page, limit }) };
}

/** Vuelve a intentar un aviso fallido (desde cero, de inmediato). */
async function retry(companyId, installationId, deliveryId) {
  const delivery = await sequelize.transaction(async (transaction) => {
    const installation = await findInCompany(ProductInstallation, companyId, installationId, { transaction, notFoundMessage: 'Instalación no encontrada' });
    if (installation.status !== 'active') throw AppError.conflict('La instalación está revocada');
    const row = await LicenseWebhookDelivery.findOne({ where: { companyId, installationId, id: deliveryId }, lock: transaction.LOCK.UPDATE, transaction });
    if (!row) throw AppError.notFound('Aviso no encontrado');
    if (row.status !== 'failed') throw AppError.conflict('Solo se reintenta un aviso fallido');
    await row.update({ status: 'pending', attempts: 0, nextAttemptAt: new Date(), lastError: null, lastStatusCode: null }, { transaction });
    if (!config.isTest) transaction.afterCommit(() => setImmediate(() => processPending().catch(() => {})));
    return row;
  });
  return serialize(delivery);
}

module.exports = { enqueue, processPending, list, retry, signatureOf, EVENT, MAX_ATTEMPTS, RETRY_DELAYS_MS };
