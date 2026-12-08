'use strict';

/**
 * Credenciales de las instalaciones de los productos (Fase 23, tarea 23.2).
 *
 * - El secreto son 32 bytes aleatorios (base64url, 43 caracteres). Se muestra
 *   UNA sola vez al crear la instalación o rotarlo.
 * - Se guarda como SHA-256 (para autenticar; el secreto es aleatorio y largo,
 *   así que no hace falta bcrypt) y cifrado con AES-256-GCM usando
 *   LICENSE_SECRETS_KEY (para firmar los webhooks, 23.4).
 * - Los productos se autentican con `Authorization: Bearer <id>.<secreto>`.
 * - Nada de esto se escribe en logs ni en la auditoría.
 */
const { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const config = require('../config/env');

const CIPHER = 'aes-256-gcm';
const FORMAT = 'v1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SECRET = /^[A-Za-z0-9_-]{43}$/;

const generateSecret = () => randomBytes(32).toString('base64url');
const hashSecret = (secret) => createHash('sha256').update(secret, 'utf8').digest('hex');

/** Compara en tiempo constante el hash del secreto recibido con el guardado. */
function verifySecret(secret, storedHash) {
  const a = Buffer.from(hashSecret(secret), 'hex');
  const b = Buffer.from(storedHash ?? '', 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Cifra el secreto: `v1.<iv>.<tag>.<cifrado>` (base64url). */
function encryptSecret(secret, key = config.licensing.secretsKey) {
  const iv = randomBytes(12);
  const cipher = createCipheriv(CIPHER, key, iv);
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return [FORMAT, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ciphertext.toString('base64url')].join('.');
}

/** Descifra el secreto (falla si la llave cambió o el valor fue alterado). */
function decryptSecret(blob, key = config.licensing.secretsKey) {
  const [format, iv, tag, ciphertext] = String(blob).split('.');
  if (format !== FORMAT || !iv || !tag || !ciphertext) throw new Error('Secreto cifrado con un formato desconocido');
  const decipher = createDecipheriv(CIPHER, key, Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]).toString('utf8');
}

/** Datos a guardar de un secreto nuevo. */
function sealSecret(secret) {
  return { secretHash: hashSecret(secret), secretCiphertext: encryptSecret(secret), secretHint: secret.slice(-4), secretRotatedAt: new Date() };
}

/**
 * Lee `Authorization: Bearer <installationId>.<secreto>`.
 * Devuelve { installationId, secret } o null si el formato no es válido.
 */
function parseBearer(header) {
  const match = /^Bearer\s+(\S+)$/i.exec(header ?? '');
  if (!match) return null;
  const token = match[1];
  const dot = token.indexOf('.');
  if (dot < 0) return null;
  const installationId = token.slice(0, dot);
  const secret = token.slice(dot + 1);
  if (!UUID.test(installationId) || !SECRET.test(secret)) return null;
  return { installationId: installationId.toLowerCase(), secret };
}

module.exports = { generateSecret, hashSecret, verifySecret, encryptSecret, decryptSecret, sealSecret, parseBearer };
