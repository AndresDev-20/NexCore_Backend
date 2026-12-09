'use strict';

const config = require('../config/env');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');

/** Detalle por campo de un error de validación/unicidad de Sequelize. */
function mapSequelizeItems(err) {
  return (err.errors || []).map((item) => ({ field: item.path, message: item.message }));
}

/** Convierte errores de librerías conocidas en AppError. Devuelve null si no lo reconoce. */
function normalizeError(err) {
  if (err instanceof AppError) return err;

  // Sequelize: el orden importa, UniqueConstraintError hereda de ValidationError.
  switch (err.name) {
    case 'SequelizeUniqueConstraintError':
      return AppError.conflict('Ya existe un registro con esos datos', mapSequelizeItems(err));
    case 'SequelizeValidationError':
      return AppError.validation(mapSequelizeItems(err));
    case 'SequelizeForeignKeyConstraintError':
      return AppError.conflict(
        'La operación no es posible porque el registro está relacionado con otros datos'
      );
    case 'SequelizeConnectionError':
    case 'SequelizeConnectionRefusedError':
    case 'SequelizeHostNotFoundError':
    case 'SequelizeConnectionTimedOutError':
    case 'SequelizeConnectionAcquireTimeoutError':
      return new AppError(
        'La base de datos no está disponible. Intenta de nuevo en unos minutos',
        503,
        'DATABASE_UNAVAILABLE'
      );
    default:
      break;
  }

  // JSON mal formado enviado por el cliente (body-parser de Express).
  if (err.type === 'entity.parse.failed') {
    return AppError.badRequest('El cuerpo de la petición no es un JSON válido');
  }

  if (err.type === 'entity.too.large') {
    return new AppError('El cuerpo de la petición es demasiado grande', 413, 'PAYLOAD_TOO_LARGE');
  }

  // Subida de archivos (multer, Fase 21).
  if (err.name === 'MulterError') {
    if (err.code === 'LIMIT_FILE_SIZE') {
      const mb = Math.round(config.storage.maxUploadBytes / (1024 * 1024));
      return new AppError(`El archivo supera el máximo de ${mb} MB`, 413, 'PAYLOAD_TOO_LARGE', [{ field: 'file', location: 'body', message: `Máximo ${mb} MB` }]);
    }
    const messages = {
      LIMIT_FILE_COUNT: 'Solo se puede subir un archivo a la vez',
      LIMIT_UNEXPECTED_FILE: 'El archivo debe enviarse en el campo "file"',
    };
    return AppError.validation([{ field: 'file', location: 'body', message: messages[err.code] ?? 'No se pudo recibir el archivo' }]);
  }

  return null;
}

/**
 * Middleware central de errores. Debe registrarse el último en app.js.
 * Express 5 envía aquí también los errores de funciones async, sin envoltorios.
 */
// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  const known = normalizeError(err);

  if (known) {
    const body = { success: false, error: { code: known.code, message: known.message } };
    if (known.details !== undefined) body.error.details = known.details;
    return res.status(known.statusCode).json(body);
  }

  // Error inesperado: se registra completo, pero al cliente no se le
  // revelan detalles internos en producción.
  logger.error('Error inesperado', err, { requestId: req.id, method: req.method, path: req.originalUrl.split('?')[0], userId: req.auth?.userId ?? null });

  // El código de referencia permite encontrar el error en los registros (Fase 30).
  const body = {
    success: false,
    error: { code: 'INTERNAL_ERROR', message: 'Ocurrió un error inesperado', requestId: req.id },
  };
  if (!config.isProduction) body.error.debug = err.message;

  return res.status(500).json(body);
}

module.exports = errorHandler;
module.exports.normalizeError = normalizeError;
