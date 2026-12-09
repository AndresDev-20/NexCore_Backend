'use strict';

/**
 * Registros de NexCore (Fase 30, tarea 30.2).
 * - Producción (o LOG_FORMAT=json): una línea JSON por evento
 *   { time, level, msg, ...campos }, fácil de buscar con `pm2 logs` o jq.
 * - Desarrollo: texto legible en la consola.
 * - Pruebas: en silencio (salvo LOG_IN_TESTS=true).
 * Nunca escribe contraseñas, tokens, cookies ni secretos: esos campos se
 * reemplazan por «[oculto]» (también dentro de objetos).
 * La interfaz es la de console (log, info, warn, error) para que las tareas
 * programadas lo reciban igual que antes.
 */
const config = require('../config/env');

const SECRET_KEYS = /pass(word)?|token|secret|authorization|cookie|api[-_]?key|seed/i;
const json = config.isProduction || process.env.LOG_FORMAT === 'json';
const silent = config.isTest && process.env.LOG_IN_TESTS !== 'true';

function redact(value, depth = 0) {
  if (value === null || typeof value !== 'object' || depth > 4) return value;
  if (value instanceof Error) return { name: value.name, message: value.message, code: value.code, stack: value.stack };
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, SECRET_KEYS.test(k) ? '[oculto]' : redact(v, depth + 1)]));
}

function write(level, args) {
  if (silent) return;
  if (!json) {
    (level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)(...args.map((a) => (a && typeof a === 'object' && !(a instanceof Error) ? redact(a) : a)));
    return;
  }
  // El último objeto plano son los campos del evento; lo demás forma el mensaje.
  const parts = [...args];
  let fields = {};
  const last = parts[parts.length - 1];
  if (last && typeof last === 'object' && !(last instanceof Error) && !Array.isArray(last)) fields = redact(parts.pop());
  const errors = parts.filter((p) => p instanceof Error);
  const msg = parts
    .filter((p) => !(p instanceof Error))
    .map((p) => (typeof p === 'string' ? p : JSON.stringify(redact(p))))
    .join(' ');
  const line = { time: new Date().toISOString(), level, msg: msg || errors[0]?.message || '', ...fields };
  if (errors.length) line.error = redact(errors[0]);
  (level === 'error' || level === 'warn' ? process.stderr : process.stdout).write(`${JSON.stringify(line)}\n`);
}

const logger = {
  info: (...args) => write('info', args),
  log: (...args) => write('info', args),
  warn: (...args) => write('warn', args),
  error: (...args) => write('error', args),
  /** Para pruebas: ¿escribe JSON? */
  isJson: json,
};

module.exports = logger;
module.exports.redact = redact;
