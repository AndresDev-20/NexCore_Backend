'use strict';

/**
 * Almacenamiento privado de archivos (Fase 21, tarea 21.1).
 *
 * Los archivos viven en `config.storage.dir`, fuera de cualquier carpeta
 * pública: solo se entregan a través del endpoint de descarga, que valida
 * permisos. Cada archivo se guarda con un nombre aleatorio sin extensión
 * (`<empresa>/<año>/<mes>/<uuid>`), así el nombre original nunca se usa como
 * ruta. Este módulo es el único que toca el disco: cambiar a un
 * almacenamiento compatible con S3 en el futuro solo cambiaría este archivo.
 */
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const config = require('../config/env');

const KEY_PATTERN = /^[0-9a-f-]{36}\/\d{4}\/\d{2}\/[0-9a-f-]{36}$/;

/** Clave nueva para un archivo de la empresa. */
function newKey(companyId, now = new Date()) {
  const year = String(now.getUTCFullYear());
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${companyId}/${year}/${month}/${randomUUID()}`;
}

/** Ruta absoluta de una clave, sin permitir salir de la carpeta (defensa ante rutas manipuladas). */
function pathOf(key) {
  if (!KEY_PATTERN.test(key)) throw new Error(`Clave de almacenamiento inválida: ${key}`);
  const root = config.storage.dir;
  const full = path.resolve(root, key);
  if (!full.startsWith(root + path.sep)) throw new Error('Ruta fuera del almacenamiento');
  return full;
}

/** Guarda el contenido de forma atómica (archivo temporal + renombrar); solo lectura para el dueño. */
async function save(key, buffer) {
  const full = pathOf(key);
  await fsp.mkdir(path.dirname(full), { recursive: true, mode: 0o700 });
  const temp = `${full}.${randomUUID()}.tmp`;
  try {
    await fsp.writeFile(temp, buffer, { flag: 'wx', mode: 0o600 });
    await fsp.rename(temp, full);
  } catch (error) {
    await fsp.rm(temp, { force: true });
    throw error;
  }
}

/** Flujo de lectura para descargar. */
function readStream(key) {
  return fs.createReadStream(pathOf(key));
}

async function exists(key) {
  try {
    await fsp.access(pathOf(key));
    return true;
  } catch {
    return false;
  }
}

/** Elimina el archivo (si ya no existe, no es error). */
async function remove(key) {
  await fsp.rm(pathOf(key), { force: true });
}

module.exports = { newKey, pathOf, save, readStream, exists, remove };
