'use strict';

const AppError = require('../utils/AppError');

/** Responde 404 a cualquier ruta que no exista. Va después de todos los routers. */
function notFound(req, res, next) {
  next(AppError.notFound(`La ruta ${req.method} ${req.originalUrl} no existe`));
}

module.exports = notFound;
