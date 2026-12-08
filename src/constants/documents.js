'use strict';

/** Documentos (Fase 21). */

const DOCUMENT_CATEGORIES = ['contract', 'quote', 'invoice', 'receipt', 'proposal', 'minutes', 'manual', 'technical', 'other'];

/**
 * Tipos permitidos: extensión → tipo MIME y cómo reconocer su contenido.
 * pdf/png/jpeg/webp: bytes iniciales propios del formato; ooxml: un ZIP de
 * Office (DOCX, XLSX, PPTX); ole: Office antiguo (DOC, XLS, PPT); text: texto
 * sin bytes nulos. No se aceptan ejecutables, ZIP sueltos ni otros formatos.
 */
const ALLOWED_FILE_TYPES = {
  pdf: { mime: 'application/pdf', check: 'pdf' },
  png: { mime: 'image/png', check: 'png' },
  jpg: { mime: 'image/jpeg', check: 'jpeg' },
  jpeg: { mime: 'image/jpeg', check: 'jpeg' },
  webp: { mime: 'image/webp', check: 'webp' },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', check: 'ooxml' },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', check: 'ooxml' },
  pptx: { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', check: 'ooxml' },
  doc: { mime: 'application/msword', check: 'ole' },
  xls: { mime: 'application/vnd.ms-excel', check: 'ole' },
  ppt: { mime: 'application/vnd.ms-powerpoint', check: 'ole' },
  txt: { mime: 'text/plain', check: 'text' },
  csv: { mime: 'text/csv', check: 'text' },
};

module.exports = { DOCUMENT_CATEGORIES, ALLOWED_FILE_TYPES };
