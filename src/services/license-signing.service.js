'use strict';

/**
 * Firma de licencias (Fase 23, tarea 23.3). Contrato v1, sección 4.
 *
 * - Llave Ed25519 a partir de la semilla LICENSE_SIGNING_SEED (32 bytes).
 * - Los tokens son JWT compactos con `alg: EdDSA`, firmados con `crypto` de
 *   Node: `jsonwebtoken` (ya instalado) no admite EdDSA y no se agrega otra
 *   dependencia.
 * - `kid` = huella corta de la llave pública, para reconocer cuál firmó.
 * - `verifyToken` es la misma verificación que debe hacer cada producto:
 *   firma, `alg`, `iss`, `aud` y `exp`. La usan las pruebas y sirve de ejemplo.
 */
const { createHash, createPrivateKey, createPublicKey, sign, verify } = require('node:crypto');
const config = require('../config/env');

/** Prefijo DER PKCS#8 de una llave privada Ed25519 (le sigue la semilla de 32 bytes). */
const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

function keysFromSeed(seed) {
  const privateKey = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]), format: 'der', type: 'pkcs8' });
  const publicKey = createPublicKey(privateKey);
  const publicDer = publicKey.export({ type: 'spki', format: 'der' });
  return {
    privateKey,
    publicKey,
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }),
    keyId: createHash('sha256').update(publicDer).digest('hex').slice(0, 16),
  };
}

let cached;
const keys = () => (cached ??= keysFromSeed(config.licensing.signingSeed));

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** Llave pública (PEM) para NEXCORE_LICENSE_PUBLIC_KEY y su huella. */
function publicKeyInfo() {
  const { publicKeyPem, keyId } = keys();
  return { algorithm: 'EdDSA', curve: 'Ed25519', keyId, publicKeyPem, derivedForDevelopment: config.licensing.signingSeedDerived };
}

/** Firma un payload como JWT EdDSA. */
function signToken(payload) {
  const { privateKey, keyId } = keys();
  const signingInput = `${b64({ alg: 'EdDSA', typ: 'JWT', kid: keyId })}.${b64(payload)}`;
  const signature = sign(null, Buffer.from(signingInput), privateKey).toString('base64url');
  return `${signingInput}.${signature}`;
}

/**
 * Verifica un token como lo haría un producto. Devuelve el payload o lanza.
 * options: { publicKeyPem, audience, issuer = 'nexcore', now = segundos actuales }
 */
function verifyToken(token, { publicKeyPem, audience, issuer = config.licensing.issuer, now = Math.floor(Date.now() / 1000) }) {
  const parts = String(token).split('.');
  if (parts.length !== 3) throw new Error('Token mal formado');
  const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  if (header.alg !== 'EdDSA') throw new Error('Algoritmo no permitido');
  const ok = verify(null, Buffer.from(`${parts[0]}.${parts[1]}`), createPublicKey(publicKeyPem), Buffer.from(parts[2], 'base64url'));
  if (!ok) throw new Error('Firma inválida');
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  if (payload.iss !== issuer) throw new Error('Emisor inválido');
  if (payload.aud !== audience) throw new Error('Audiencia inválida');
  if (typeof payload.exp !== 'number' || payload.exp <= now) throw new Error('Token vencido');
  return payload;
}

module.exports = { publicKeyInfo, signToken, verifyToken, keysFromSeed };
