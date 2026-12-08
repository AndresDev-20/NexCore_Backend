'use strict';

/**
 * Canal de correo de los avisos (Fase 29, tarea 29.3).
 *
 * Bandeja de salida, como los webhooks de licencias:
 * - `enqueueMany` crea los correos en la MISMA transacción que el aviso (si la
 *   acción se revierte, no sale correo) y, al confirmarse, los envía en
 *   segundo plano.
 * - Si el envío falla, se reintenta a 1, 5, 30 y 120 minutos (lo hace el
 *   proceso que corre cada minuto). Agotados → `failed`. Un rechazo definitivo
 *   del servidor (código 5xx, p. ej. buzón inexistente) → `failed` de una vez;
 *   un error de autenticación sí se reintenta (se puede corregir el .env).
 * - Cada envío se "reserva" con un UPDATE atómico: dos procesos no envían el
 *   mismo correo a la vez.
 * - Apagado (sin SMTP_HOST): no se crea nada; los avisos siguen en la bandeja.
 *
 * El correo lleva solo lo que ya dice el aviso (título, detalle y enlace): sin
 * montos de más ni datos que el usuario no vería en NexCore.
 */
const { Op } = require('sequelize');
const config = require('../config/env');
const { EmailDelivery } = require('../api/models');
const { PREFERENCES_PATH } = require('../constants/notifications');

/** Espera antes de cada reintento (4 reintentos → 5 intentos en total). */
const RETRY_DELAYS_MS = [1, 5, 30, 120].map((minutes) => minutes * 60 * 1000);
const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
/** Reserva de un correo mientras se envía (si el proceso muere, se retoma después). */
const LEASE_MS = 2 * 60 * 1000;
const SUBJECT_PREFIX = '[NexCore] ';

/* ------------------------------ transporte ------------------------------ */

let transport = null;
let testTransport = null;

/** En pruebas se inyecta un transporte falso (nunca se conecta a un SMTP real). */
function setTransportForTests(fake) {
  if (!config.isTest) throw new Error('setTransportForTests solo existe en pruebas');
  testTransport = fake;
}

/** ¿Está el correo encendido? (SMTP configurado en el .env, o el transporte de prueba). */
const isEnabled = () => Boolean(testTransport) || config.mail.enabled;

function transportOf() {
  if (testTransport) return testTransport;
  if (!config.mail.enabled) return null;
  if (!transport) {
    const nodemailer = require('nodemailer');
    transport = nodemailer.createTransport({
      host: config.mail.host,
      port: config.mail.port,
      secure: config.mail.secure,
      auth: config.mail.user ? { user: config.mail.user, pass: config.mail.pass } : undefined,
      // Sin quedarse colgado si el servidor no responde.
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
  }
  return transport;
}

/* ------------------------------ contenido ------------------------------ */

const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

const absoluteUrl = (path) => (path ? `${config.app.frontendUrl.replace(/\/+$/, '')}${path}` : null);

/**
 * Texto del correo de un aviso. Se guarda tal cual en la bandeja de salida
 * (lo que se envía es lo que quedó registrado).
 */
function composeText({ fullName, title, body, linkUrl }) {
  const lines = [`Hola ${fullName},`, '', title];
  if (body) lines.push('', body);
  if (linkUrl) lines.push('', `Ver en NexCore: ${linkUrl}`);
  lines.push('', '—', 'Recibes este correo por tus preferencias de avisos de NexCore.', `Cámbialas aquí: ${absoluteUrl(PREFERENCES_PATH)}`);
  return lines.join('\n');
}

/** HTML sencillo a partir del texto guardado (todo escapado; el enlace, como botón). */
function composeHtml(delivery) {
  const paragraphs = delivery.bodyText
    .split('\n\n')
    .filter((block) => !block.startsWith('Ver en NexCore: '))
    .map((block) => {
      const footer = block.startsWith('—');
      const html = escapeHtml(block).replace(/\n/g, '<br>');
      return footer
        ? `<p style="margin:24px 0 0;color:#6b7686;font-size:12px;line-height:1.5">${html}</p>`
        : `<p style="margin:0 0 14px;line-height:1.55">${html}</p>`;
    });
  if (delivery.linkUrl) {
    const button = `<p style="margin:8px 0 14px"><a href="${escapeHtml(delivery.linkUrl)}" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#006cff;color:#ffffff;text-decoration:none;font-weight:600">Ver en NexCore</a></p>`;
    paragraphs.splice(paragraphs.length - 1, 0, button);
  }
  return `<!doctype html><html lang="es"><body style="margin:0;padding:24px;background:#f4f7fa;font-family:Segoe UI,Arial,sans-serif;color:#061126;font-size:15px">
<div style="max-width:560px;margin:0 auto;padding:28px;background:#ffffff;border-radius:12px;border:1px solid #e3e8ef">
<p style="margin:0 0 20px;font-weight:700;color:#006cff;letter-spacing:.02em">NexCore</p>
${paragraphs.join('\n')}
</div></body></html>`;
}

/* ------------------------------ bandeja ------------------------------ */

/**
 * Crea los correos de un aviso para varios usuarios (dentro de la transacción
 * del aviso). recipients: [{ id, email, fullName }]. payload: el del aviso.
 * Con dedupeKey, cada usuario lo recibe una sola vez (índice único).
 * Devuelve cuántos se registraron.
 */
async function enqueueMany(companyId, recipients, payload, { transaction } = {}) {
  if (!isEnabled()) return 0;
  const withEmail = recipients.filter((user) => user.email);
  if (withEmail.length === 0) return 0;
  const linkUrl = absoluteUrl(payload.linkPath);
  const title = String(payload.title).slice(0, 200);
  const body = payload.body ? String(payload.body).slice(0, 500) : null;
  const now = new Date();
  const rows = withEmail.map((user) => ({
    companyId,
    userId: user.id,
    notificationType: payload.type,
    toEmail: user.email,
    subject: `${SUBJECT_PREFIX}${title}`.slice(0, 200),
    bodyText: composeText({ fullName: user.fullName, title, body, linkUrl }),
    linkUrl: linkUrl?.slice(0, 500) ?? null,
    dedupeKey: payload.dedupeKey ?? null,
    status: 'pending',
    attempts: 0,
    nextAttemptAt: now,
  }));
  await EmailDelivery.bulkCreate(rows, { transaction, ignoreDuplicates: Boolean(payload.dedupeKey) });
  scheduleSoon(transaction);
  return rows.length;
}

/** Envía en segundo plano al confirmarse la transacción (en pruebas se llama a mano). */
function scheduleSoon(transaction) {
  if (config.isTest) return;
  const run = () => setImmediate(() => processPending().catch((error) => console.error('[correo] Error al enviar:', error.message)));
  if (transaction) transaction.afterCommit(run);
  else run();
}

/** ¿El error del SMTP es definitivo? (5xx salvo autenticación, que se puede corregir). */
function isPermanent(error) {
  if (error.code === 'EAUTH') return false;
  return Number.isInteger(error.responseCode) && error.responseCode >= 500 && error.responseCode < 600;
}

/** Error en palabras (con el código para quien lo depura); nunca incluye la contraseña. */
function describeError(error) {
  const known = {
    EAUTH: 'El servidor de correo rechazó el usuario o la contraseña',
    ECONNECTION: 'No se pudo conectar con el servidor de correo',
    ETIMEDOUT: 'El servidor de correo no respondió a tiempo',
    EDNS: 'No se encontró el servidor de correo',
    ESOCKET: 'Se cortó la conexión con el servidor de correo',
    EENVELOPE: 'El servidor de correo rechazó el destinatario',
  };
  // nodemailer agrupa los errores de red en ESOCKET: el motivo real va en el mensaje.
  const refused = /ECONNREFUSED|EHOSTUNREACH/.test(error.message ?? '');
  const base = refused ? known.ECONNECTION : (known[error.code] ?? 'No se pudo enviar el correo');
  const detail = error.responseCode ? `${error.responseCode}` : refused ? 'ECONNREFUSED' : (error.code ?? error.message);
  return `${base} (${detail})`.slice(0, 300);
}

/** Envía un correo ya reservado. Devuelve { ok, messageId?, error?, permanent? }. */
async function send(delivery) {
  const mailer = transportOf();
  if (!mailer) return { ok: false, error: 'El correo no está configurado (SMTP_HOST)', permanent: false };
  try {
    const info = await mailer.sendMail({
      from: config.mail.from ?? 'NexCore <pruebas@nexcore.test>',
      to: delivery.toEmail,
      subject: delivery.subject,
      text: delivery.bodyText,
      html: composeHtml(delivery),
    });
    return { ok: true, messageId: info?.messageId ? String(info.messageId).slice(0, 250) : null };
  } catch (error) {
    return { ok: false, error: describeError(error), permanent: isPermanent(error) };
  }
}

/** Intenta un correo reservado y guarda el resultado. Devuelve 'sent' | 'retried' | 'failed'. */
async function attempt(delivery) {
  const attempts = delivery.attempts + 1;
  const attemptAt = new Date();
  const result = await send(delivery);
  if (result.ok) {
    await delivery.update({ status: 'sent', attempts, lastAttemptAt: attemptAt, sentAt: attemptAt, nextAttemptAt: null, lastError: null, messageId: result.messageId });
    return 'sent';
  }
  if (result.permanent || attempts >= MAX_ATTEMPTS) {
    await delivery.update({ status: 'failed', attempts, lastAttemptAt: attemptAt, nextAttemptAt: null, lastError: result.error });
    console.error(`[correo] No se envió el correo ${delivery.id} (${delivery.notificationType}): ${result.error}`);
    return 'failed';
  }
  await delivery.update({ attempts, lastAttemptAt: attemptAt, nextAttemptAt: new Date(attemptAt.getTime() + RETRY_DELAYS_MS[attempts - 1]), lastError: result.error });
  return 'retried';
}

/** Reserva atómica de un correo pendiente: false si otro proceso ya lo tomó. */
async function claim(delivery, now) {
  const [claimed] = await EmailDelivery.update(
    { nextAttemptAt: new Date(now.getTime() + LEASE_MS) },
    { where: { id: delivery.id, status: 'pending', nextAttemptAt: delivery.nextAttemptAt } }
  );
  return claimed === 1;
}

/**
 * Envía los correos pendientes cuyo turno llegó. Devuelve { sent, retried, failed }.
 * options: { now, limit }
 */
async function processPending({ now = new Date(), limit = 50 } = {}) {
  const totals = { sent: 0, retried: 0, failed: 0 };
  if (!isEnabled()) return totals;
  const due = await EmailDelivery.findAll({
    where: { status: 'pending', nextAttemptAt: { [Op.lte]: now } },
    order: [['nextAttemptAt', 'ASC']],
    limit,
  });
  for (const delivery of due) {
    if (!(await claim(delivery, now))) continue;
    totals[await attempt(delivery)] += 1;
  }
  return totals;
}

/**
 * Correo de prueba al propio usuario, enviado de inmediato (para comprobar el
 * SMTP). Queda en la bandeja como cualquier otro: si falla, se reintenta.
 * Devuelve { status, error }.
 */
async function sendTest(companyId, user) {
  const delivery = await EmailDelivery.create({
    companyId,
    userId: user.id,
    notificationType: 'system.test',
    toEmail: user.email,
    subject: `${SUBJECT_PREFIX}Correo de prueba`,
    bodyText: composeText({
      fullName: user.fullName,
      title: 'Correo de prueba',
      body: 'Si lees esto, NexCore puede enviarte avisos por correo.',
      linkUrl: null,
    }),
    status: 'pending',
    attempts: 0,
    nextAttemptAt: new Date(),
  });
  if (!(await claim(delivery, new Date()))) return { status: 'pending', error: null };
  const outcome = await attempt(delivery);
  await delivery.reload();
  return { status: outcome === 'retried' ? 'pending' : outcome, error: delivery.lastError };
}

/** Borra los correos enviados o fallidos con más de `days` días (mantenimiento). */
async function purgeFinished(days, now = new Date()) {
  return EmailDelivery.destroy({ where: { status: ['sent', 'failed'], updatedAt: { [Op.lt]: new Date(now.getTime() - days * 86_400_000) } } });
}

module.exports = {
  RETRY_DELAYS_MS,
  MAX_ATTEMPTS,
  isEnabled,
  setTransportForTests,
  composeText,
  composeHtml,
  enqueueMany,
  processPending,
  sendTest,
  purgeFinished,
};
