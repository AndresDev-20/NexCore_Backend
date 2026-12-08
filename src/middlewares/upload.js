'use strict';

const multer = require('multer');
const config = require('../config/env');

/**
 * Recibe un solo archivo en el campo `file` (multipart/form-data), en memoria:
 * el servicio revisa su contenido y calcula su huella antes de guardarlo en el
 * almacenamiento privado. Debe ir DESPUÉS de authenticate y authorize, para no
 * recibir archivos de quien no puede subirlos.
 */
const uploader = multer({
  storage: multer.memoryStorage(),
  // Nombres con tildes o ñ: por defecto se leerían como latin1 («ClÃ­nica»).
  defParamCharset: 'utf8',
  limits: { fileSize: config.storage.maxUploadBytes, files: 1, fields: 10, fieldSize: 10 * 1024, parts: 12 },
});

const singleFile = (field = 'file') => uploader.single(field);

module.exports = { singleFile };
