'use strict';

const { validationResult, matchedData } = require('express-validator');
const AppError = require('../utils/AppError');

/**
 * Ejecuta un conjunto de reglas de express-validator y detiene la petición
 * con 422 si alguna falla.
 *
 * Los datos validados y saneados quedan en `req.validated` (body, params y
 * query combinados). Los controladores deben leer de ahí y no de req.body:
 * así solo llegan al servicio los campos declarados en el validador.
 *
 * Nota Express 5: req.query es de solo lectura y se recalcula en cada acceso,
 * por eso los saneamientos (toInt, default, trim) solo se ven en req.validated.
 *
 * Uso en un router:
 *   router.post('/', validate(createClientRules), clientsController.create);
 */
function validate(rules) {
  return async function validationMiddleware(req, res, next) {
    for (const rule of rules) {
      await rule.run(req);
    }

    const result = validationResult(req);
    if (!result.isEmpty()) {
      const details = result.array({ onlyFirstError: true }).map((error) => ({
        field: error.path,
        location: error.location,
        message: error.msg,
      }));
      return next(AppError.validation(details));
    }

    req.validated = matchedData(req, { includeOptionals: true });
    return next();
  };
}

module.exports = validate;
