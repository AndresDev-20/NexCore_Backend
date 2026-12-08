'use strict';

/**
 * Genera la llave de firma de licencias (Fase 23): `npm run keys:license`.
 *
 * Imprime:
 * - LICENSE_SIGNING_SEED (va SOLO en el .env de NexCore; es secreta);
 * - la llave pública (PEM) que cada producto pone en NEXCORE_LICENSE_PUBLIC_KEY.
 * - LICENSE_SECRETS_KEY (llave AES de los secretos de las instalaciones), por comodidad.
 *
 * No escribe archivos: el propietario copia los valores donde corresponda.
 * Cambiar la semilla invalida las licencias ya emitidas (cada producto debe
 * recibir la llave pública nueva).
 */
const { randomBytes } = require('node:crypto');
const { keysFromSeed } = require('../src/services/license-signing.service');

const seed = randomBytes(32);
const { publicKeyPem, keyId } = keysFromSeed(seed);

console.log('# --- .env de NexCore (secreto: no compartir) ---');
console.log(`LICENSE_SIGNING_SEED=${seed.toString('hex')}`);
console.log(`LICENSE_SECRETS_KEY=${randomBytes(32).toString('hex')}`);
console.log('');
console.log(`# --- Llave pública para los productos (NEXCORE_LICENSE_PUBLIC_KEY), kid ${keyId} ---`);
console.log(publicKeyPem.trim());
