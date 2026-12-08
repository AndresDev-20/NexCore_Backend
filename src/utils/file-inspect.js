'use strict';

/**
 * Revisión de un archivo subido (Fase 21): no se confía en el tipo que declara
 * el navegador. Se exige una extensión permitida y que el contenido real
 * corresponda a ella (bytes iniciales del formato). Así un ejecutable
 * renombrado a .pdf se rechaza.
 */
const path = require('node:path');
const AppError = require('./AppError');
const { ALLOWED_FILE_TYPES } = require('../constants/documents');

const startsWith = (buffer, bytes, offset = 0) => bytes.every((b, i) => buffer[offset + i] === b);

const CHECKS = {
  pdf: (b) => startsWith(b, [0x25, 0x50, 0x44, 0x46, 0x2d]), // %PDF-
  png: (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  jpeg: (b) => startsWith(b, [0xff, 0xd8, 0xff]),
  webp: (b) => startsWith(b, [0x52, 0x49, 0x46, 0x46]) && startsWith(b, [0x57, 0x45, 0x42, 0x50], 8), // RIFF....WEBP
  // DOCX/XLSX/PPTX son ZIP con [Content_Types].xml; un ZIP cualquiera no pasa.
  ooxml: (b) => startsWith(b, [0x50, 0x4b, 0x03, 0x04]) && b.includes('[Content_Types].xml'),
  ole: (b) => startsWith(b, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
  // Texto: sin bytes nulos en el primer bloque.
  text: (b) => !b.subarray(0, 8192).includes(0x00),
};

const invalidFile = (message) => AppError.validation([{ field: 'file', location: 'body', message }]);

/** Nombre original limpio: sin rutas ni caracteres de control, máximo 255. */
function cleanName(name) {
  const base = path.basename(String(name ?? '').replace(/\\/g, '/'));
  // eslint-disable-next-line no-control-regex
  const cleaned = base.normalize('NFC').replace(/[\u0000-\u001f\u007f"<>|]/g, '').trim();
  return cleaned.slice(-255) || 'archivo';
}

/**
 * Revisa el archivo de multer ({ originalname, buffer, size }).
 * Devuelve { originalName, extension, mimeType, sizeBytes } o lanza 422.
 */
function inspectUpload(file) {
  if (!file || !file.buffer) throw invalidFile('Adjunta el archivo');
  if (file.size === 0) throw invalidFile('El archivo está vacío');
  const originalName = cleanName(file.originalname);
  const extension = path.extname(originalName).slice(1).toLowerCase();
  const type = ALLOWED_FILE_TYPES[extension];
  if (!type) {
    throw invalidFile(`Tipo de archivo no permitido. Se aceptan: ${Object.keys(ALLOWED_FILE_TYPES).join(', ')}`);
  }
  if (!CHECKS[type.check](file.buffer)) {
    throw invalidFile(`El contenido del archivo no corresponde a un .${extension}`);
  }
  return { originalName, extension, mimeType: type.mime, sizeBytes: file.size };
}

module.exports = { inspectUpload, cleanName };
