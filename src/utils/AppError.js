'use strict';

/**
 * Error controlado de la aplicación.
 *
 * Los servicios lanzan `AppError` cuando una regla de negocio falla. El
 * middleware de errores lo traduce a una respuesta HTTP con el código y el
 * mensaje indicados. Cualquier otro error se considera inesperado (500).
 */
class AppError extends Error {
  /**
   * @param {string} message  Mensaje legible para el cliente (en español).
   * @param {number} statusCode Código HTTP.
   * @param {string} code      Código estable para el frontend (p. ej. NOT_FOUND).
   * @param {Array|object} [details] Información adicional (p. ej. errores de validación).
   */
  constructor(message, statusCode = 500, code = 'INTERNAL_ERROR', details = undefined) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.isOperational = true;
  }

  static badRequest(message = 'Solicitud inválida', details) {
    return new AppError(message, 400, 'BAD_REQUEST', details);
  }

  static unauthorized(message = 'No autenticado') {
    return new AppError(message, 401, 'UNAUTHORIZED');
  }

  static forbidden(message = 'No tienes permiso para realizar esta acción') {
    return new AppError(message, 403, 'FORBIDDEN');
  }

  static notFound(message = 'Recurso no encontrado') {
    return new AppError(message, 404, 'NOT_FOUND');
  }

  static conflict(message = 'El recurso ya existe o está en conflicto', details) {
    return new AppError(message, 409, 'CONFLICT', details);
  }

  static validation(details, message = 'Los datos enviados no son válidos') {
    return new AppError(message, 422, 'VALIDATION_ERROR', details);
  }
}

module.exports = AppError;
