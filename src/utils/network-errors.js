'use strict';

/**
 * Errores de red más comunes, en palabras (con el código para quien lo
 * depura). Los usan los webhooks de licencias (Fase 23) y el monitoreo (Fase 29).
 */
const NETWORK_ERRORS = {
  ENOTFOUND: 'No se encontró el dominio',
  EAI_AGAIN: 'No se pudo resolver el dominio',
  ECONNREFUSED: 'Rechazó la conexión',
  ECONNRESET: 'Cortó la conexión',
  ETIMEDOUT: 'No respondió a tiempo',
  EHOSTUNREACH: 'No se pudo llegar al servidor',
  CERT_HAS_EXPIRED: 'Su certificado HTTPS venció',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'Su certificado HTTPS es autofirmado',
  SELF_SIGNED_CERT_IN_CHAIN: 'Su certificado HTTPS es autofirmado',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'Su certificado HTTPS no es válido',
  ERR_TLS_CERT_ALTNAME_INVALID: 'Su certificado HTTPS no corresponde al dominio',
};

/** Error de fetch (o de un socket) en palabras. */
function networkError(error) {
  const code = error.cause?.code ?? error.code;
  if (code && NETWORK_ERRORS[code]) return `${NETWORK_ERRORS[code]} (${code})`;
  return `No se pudo conectar (${code ?? error.cause?.message ?? error.message})`;
}

module.exports = { NETWORK_ERRORS, networkError };
