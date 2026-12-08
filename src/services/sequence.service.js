'use strict';

/**
 * Consecutivos por empresa (PRJ-0001, CTR-0001…).
 *
 * Siempre dentro de la transacción que crea el registro: la fila del
 * consecutivo queda bloqueada hasta el COMMIT, así que dos creaciones
 * simultáneas esperan su turno y nunca reciben el mismo número. Si la
 * transacción falla, el número no se consume.
 */
const { sequelize } = require('../api/models');

const PAD_LENGTH = 4;

/** Siguiente número (1, 2, 3…) del consecutivo `name` de la empresa. */
async function nextValue(companyId, name, transaction) {
  if (!transaction) throw new Error('nextValue() requiere una transacción');

  // Una sola sentencia atómica: crea la fila (entregando el 1) o incrementa la
  // existente. Toma el bloqueo exclusivo de la fila desde el principio; un
  // INSERT IGNORE + SELECT … FOR UPDATE tomaba primero un bloqueo compartido y
  // dos creaciones simultáneas terminaban en deadlock.
  await sequelize.query(
    `INSERT INTO company_sequences (company_id, name, next_value, created_at, updated_at)
     VALUES (?, ?, 2, NOW(), NOW())
     ON DUPLICATE KEY UPDATE next_value = next_value + 1, updated_at = NOW()`,
    { replacements: [companyId, name], transaction }
  );
  // La fila ya está bloqueada por esta transacción: el número entregado es el anterior.
  const [[row]] = await sequelize.query(
    'SELECT next_value - 1 AS value FROM company_sequences WHERE company_id = ? AND name = ?',
    { replacements: [companyId, name], transaction }
  );
  return Number(row.value);
}

/** formatCode('PRJ-', 7) → 'PRJ-0007' (con más de 9999 crece: 'PRJ-10000'). */
function formatCode(prefix, value) {
  return `${prefix}${String(value).padStart(PAD_LENGTH, '0')}`;
}

/** Código siguiente ya formateado. */
async function nextCode(companyId, name, prefix, transaction) {
  return formatCode(prefix, await nextValue(companyId, name, transaction));
}

module.exports = { nextValue, nextCode, formatCode };
