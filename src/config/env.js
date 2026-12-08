'use strict';

/**
 * Configuración central de la aplicación.
 *
 * Es el único lugar que lee `process.env`. El resto del código importa este
 * objeto, así las variables se validan una sola vez al arrancar y un error de
 * configuración detiene el proceso antes de aceptar peticiones.
 */
const path = require('node:path');
const { createHash } = require('node:crypto');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../../.env'), quiet: true });

const VALID_ENVIRONMENTS = ['development', 'test', 'production'];

const nodeEnv = process.env.NODE_ENV || 'development';

if (!VALID_ENVIRONMENTS.includes(nodeEnv)) {
  throw new Error(
    `NODE_ENV inválido: "${nodeEnv}". Valores permitidos: ${VALID_ENVIRONMENTS.join(', ')}`
  );
}

function toPort(value, fallback) {
  const port = Number.parseInt(value ?? fallback, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`PORT inválido: "${value}"`);
  }
  return port;
}

function toList(value) {
  return (value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

// CORS_ORIGIN admite uno o varios orígenes separados por coma.
const corsOrigins = toList(process.env.CORS_ORIGIN);

if (nodeEnv === 'production' && corsOrigins.length === 0) {
  throw new Error('CORS_ORIGIN es obligatorio en producción');
}

// ---------- Autenticación ----------
const jwtSecret = process.env.JWT_SECRET || '';

if (jwtSecret.length < 32) {
  throw new Error('JWT_SECRET es obligatorio y debe tener al menos 32 caracteres');
}
if (nodeEnv === 'production' && /cambiar|change|desarrollo|example/i.test(jwtSecret)) {
  throw new Error('JWT_SECRET de producción no puede ser el valor de ejemplo. Genera uno aleatorio.');
}

// ---------- Licencias de productos (Fase 23) ----------
// Llave AES-256 (32 bytes, en hex o base64) que cifra los secretos de las
// instalaciones (se necesitan en claro para firmar los webhooks). Obligatoria
// en producción. En desarrollo y pruebas, si falta, se deriva de JWT_SECRET.
function licenseSecretsKey() {
  const raw = (process.env.LICENSE_SECRETS_KEY || '').trim();
  if (!raw) {
    if (nodeEnv === 'production') throw new Error('LICENSE_SECRETS_KEY es obligatoria en producción (32 bytes en hex o base64)');
    return { key: createHash('sha256').update(`nexcore-dev-license-secrets:${jwtSecret}`).digest(), derived: true };
  }
  const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  if (key.length !== 32) throw new Error('LICENSE_SECRETS_KEY debe tener 32 bytes (64 caracteres hex o 44 en base64)');
  return { key, derived: false };
}
const licenseKey = licenseSecretsKey();

// Semilla Ed25519 (32 bytes en hex) con la que NexCore firma las licencias.
// Obligatoria en producción. En desarrollo y pruebas, si falta, se deriva de
// JWT_SECRET (la llave pública cambia si cambia JWT_SECRET).
function licenseSigningSeed() {
  const raw = (process.env.LICENSE_SIGNING_SEED || '').trim();
  if (!raw) {
    if (nodeEnv === 'production') throw new Error('LICENSE_SIGNING_SEED es obligatoria en producción (32 bytes en hex: npm run keys:license)');
    return { seed: createHash('sha256').update(`nexcore-dev-license-signing:${jwtSecret}`).digest(), derived: true };
  }
  if (!/^[0-9a-f]{64}$/i.test(raw)) throw new Error('LICENSE_SIGNING_SEED debe tener 64 caracteres hex (npm run keys:license)');
  return { seed: Buffer.from(raw, 'hex'), derived: false };
}
const signingSeed = licenseSigningSeed();

function toPositiveInt(value, fallback, name) {
  const number = Number.parseInt(value ?? fallback, 10);
  if (!Number.isInteger(number) || number < 1) throw new Error(`${name} inválido: "${value}"`);
  return number;
}

// ---------- Correo (Fase 29) ----------
// Apagado mientras SMTP_HOST esté vacío. Si se configura, SMTP_FROM es
// obligatorio y usuario y contraseña van juntos: una configuración a medias
// detiene el arranque en vez de fallar en silencio al enviar.
function mailConfig() {
  const host = (process.env.SMTP_HOST || '').trim();
  if (!host) return { enabled: false };
  const from = (process.env.SMTP_FROM || '').trim();
  if (!from) throw new Error('SMTP_FROM es obligatorio cuando SMTP_HOST está configurado (p. ej. "NexCore <avisos@tudominio.com>")');
  const user = (process.env.SMTP_USER || '').trim();
  const pass = process.env.SMTP_PASS || '';
  if (Boolean(user) !== Boolean(pass)) throw new Error('SMTP_USER y SMTP_PASS deben configurarse juntos');
  const port = toPort(process.env.SMTP_PORT || 587, 587);
  const secureRaw = (process.env.SMTP_SECURE || '').trim().toLowerCase();
  if (secureRaw && !['true', 'false'].includes(secureRaw)) throw new Error(`SMTP_SECURE inválido: "${process.env.SMTP_SECURE}" (true o false)`);
  // 465 = TLS desde el inicio; 587 = STARTTLS (nodemailer lo exige si el servidor lo ofrece).
  const secure = secureRaw ? secureRaw === 'true' : port === 465;
  return { enabled: true, host, port, secure, user: user || null, pass: pass || null, from };
}

const config = Object.freeze({
  env: nodeEnv,
  isProduction: nodeEnv === 'production',
  isTest: nodeEnv === 'test',
  app: Object.freeze({
    name: 'NexCore API',
    port: toPort(process.env.PORT, 4000),
    // Interfaz donde escucha. En producción, solo 127.0.0.1: la API se publica
    // únicamente a través de Nginx (Fase 30). Vacío fuera de producción = todas.
    host: (process.env.HOST || '').trim() || (nodeEnv === 'production' ? '127.0.0.1' : undefined),
    apiPrefix: '/api/v1',
    // Número de proxies de confianza (Nginx = 1). Necesario para leer la IP real.
    trustProxy: Number.parseInt(process.env.TRUST_PROXY || '0', 10),
    bodyLimit: process.env.BODY_LIMIT || '1mb',
    timezone: process.env.TZ || 'America/Bogota',
    // URL pública del frontend (enlaces en correos, etc.).
    frontendUrl: process.env.APP_URL || 'http://localhost:5173',
  }),
  cors: Object.freeze({
    origins: Object.freeze(corsOrigins),
  }),
  auth: Object.freeze({
    jwtSecret,
    jwtIssuer: 'nexcore-api',
    jwtAudience: 'nexcore-web',
    // Token de acceso corto (acordado: 15 min). JWT_EXPIRES_IN ya no se usa.
    accessTokenTtl: process.env.JWT_ACCESS_EXPIRES_IN || '15m',
    refreshTokenDays: toPositiveInt(process.env.REFRESH_TOKEN_DAYS, 7, 'REFRESH_TOKEN_DAYS'),
    refreshCookieName: 'nexcore_rt',
    bcryptRounds: 12,
    maxFailedAttempts: toPositiveInt(process.env.AUTH_MAX_FAILED_ATTEMPTS, 5, 'AUTH_MAX_FAILED_ATTEMPTS'),
    lockMinutes: toPositiveInt(process.env.AUTH_LOCK_MINUTES, 15, 'AUTH_LOCK_MINUTES'),
    // Un inicio de sesión fallido tarda al menos esto (Fase 30): con o sin
    // usuario existente responde igual de lento, y no se puede deducir quién
    // tiene cuenta midiendo el tiempo. En pruebas, 0 (para no alargar la suite).
    failedLoginMinMs: nodeEnv === 'test' ? 0 : toPositiveInt(process.env.AUTH_FAILED_LOGIN_MIN_MS, 1000, 'AUTH_FAILED_LOGIN_MIN_MS'),
  }),
  rateLimit: Object.freeze({
    apiPerMinute: toPositiveInt(process.env.RATE_LIMIT_API_PER_MINUTE, 300, 'RATE_LIMIT_API_PER_MINUTE'),
    loginPer15Min: toPositiveInt(process.env.RATE_LIMIT_LOGIN_PER_15MIN, 20, 'RATE_LIMIT_LOGIN_PER_15MIN'),
  }),
  storage: Object.freeze({
    // Carpeta privada de los archivos subidos (fuera de lo público; respaldarla).
    // Por defecto Backend/storage/<entorno>, así desarrollo y pruebas no se mezclan.
    dir: path.resolve(process.env.STORAGE_DIR || path.resolve(__dirname, '../../storage', nodeEnv)),
    maxUploadBytes: toPositiveInt(process.env.UPLOAD_MAX_MB, 20, 'UPLOAD_MAX_MB') * 1024 * 1024,
  }),
  licensing: Object.freeze({
    secretsKey: licenseKey.key,
    secretsKeyDerived: licenseKey.derived,
    signingSeed: signingSeed.seed,
    signingSeedDerived: signingSeed.derived,
    issuer: 'nexcore',
    // Vigencia del token de licencias (contrato: 72 horas; el producto renueva cada 6).
    tokenTtlHours: 72,
  }),
  jobs: Object.freeze({
    // Días que se conservan las sesiones vencidas o revocadas antes de borrarlas.
    sessionRetentionDays: toPositiveInt(process.env.SESSION_RETENTION_DAYS, 30, 'SESSION_RETENTION_DAYS'),
    // Recordatorios (21.4): días de anticipación para vencimientos y renovaciones.
    reminderDueDays: toPositiveInt(process.env.REMINDER_DUE_DAYS, 7, 'REMINDER_DUE_DAYS'),
    reminderRenewalDays: toPositiveInt(process.env.REMINDER_RENEWAL_DAYS, 30, 'REMINDER_RENEWAL_DAYS'),
    // Días que se conservan las notificaciones ya leídas.
    notificationRetentionDays: toPositiveInt(process.env.NOTIFICATION_RETENTION_DAYS, 90, 'NOTIFICATION_RETENTION_DAYS'),
  }),
  mail: Object.freeze(mailConfig()),
  monitoring: Object.freeze({
    // Chequeos HTTP/SSL hacia direcciones internas (localhost, 10.x, 192.168.x…).
    // Apagado en producción: evita que un sitio configurado sirva para sondear la
    // red del VPS. En desarrollo y pruebas se permite (sitios locales).
    allowPrivateTargets: (process.env.MONITORING_ALLOW_PRIVATE_TARGETS || (nodeEnv === 'production' ? 'false' : 'true')).trim().toLowerCase() === 'true',
  }),
});

module.exports = config;
