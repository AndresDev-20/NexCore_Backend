'use strict';

const crypto = require('node:crypto');

/**
 * Contraseña temporal para usuarios nuevos o restablecidos.
 * - 12 caracteres aleatorios criptográficamente seguros.
 * - Sin caracteres que se confunden al dictarla o leerla (0/O, 1/l/I).
 * - Siempre con letras y números (cumple la política de contraseñas).
 * Se muestra una sola vez; el usuario debe cambiarla al entrar.
 */
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz';
const DIGITS = '23456789';
const ALPHABET = LETTERS + DIGITS;
const LENGTH = 12;

function pick(chars) {
  return chars[crypto.randomInt(chars.length)];
}

function generateTemporaryPassword() {
  const chars = [pick(LETTERS), pick(DIGITS)];
  while (chars.length < LENGTH) chars.push(pick(ALPHABET));

  // Mezcla (Fisher–Yates) para que la letra y el número garantizados no queden siempre al inicio.
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

module.exports = { generateTemporaryPassword };
