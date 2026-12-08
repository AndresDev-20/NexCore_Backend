'use strict';

/**
 * ¿Un destino de red es interno? (Fase 29). Los chequeos de monitoreo no
 * deben poder apuntar a la red del propio VPS (localhost, redes privadas,
 * metadatos del proveedor 169.254.169.254…), salvo que se permita en el .env.
 */
const dns = require('node:dns/promises');
const net = require('node:net');

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  const lower = ip.toLowerCase();
  if (lower === '::' || lower === '::1') return true;
  if (lower.startsWith('::ffff:')) return isPrivateIp(lower.slice(7));
  return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(lower);
}

/**
 * Resuelve el host y devuelve un error en palabras si alguna de sus
 * direcciones es interna (o si no existe). null = se puede chequear.
 */
async function blockedReason(hostname, { allowPrivate }) {
  const host = hostname.replace(/^\[|\]$/g, '');
  let addresses;
  try {
    addresses = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  } catch (error) {
    return error.code === 'ENOTFOUND' ? 'No se encontró el dominio (ENOTFOUND)' : `No se pudo resolver el dominio (${error.code ?? 'DNS'})`;
  }
  if (!allowPrivate && addresses.some((a) => isPrivateIp(a.address))) return 'Apunta a una dirección interna: no se revisa por seguridad';
  return null;
}

module.exports = { isPrivateIp, blockedReason };
