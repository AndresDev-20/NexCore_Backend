'use strict';

/**
 * Formato único de respuestas exitosas.
 *
 *   { "success": true, "data": ..., "meta": { ... } }
 *
 * Los errores usan { "success": false, "error": { code, message, details } }
 * y los genera exclusivamente el middleware errorHandler.
 */
function sendSuccess(res, data = null, { statusCode = 200, meta } = {}) {
  const body = { success: true, data };
  if (meta) body.meta = meta;
  return res.status(statusCode).json(body);
}

function sendCreated(res, data, options = {}) {
  return sendSuccess(res, data, { ...options, statusCode: 201 });
}

function sendNoContent(res) {
  return res.status(204).end();
}

/**
 * Listado paginado: { success, data: [...], meta: { page, limit, total, ... } }.
 * `meta` se construye con buildPaginationMeta (utils/pagination.js).
 */
function sendPaginated(res, rows, meta) {
  return sendSuccess(res, rows, { meta });
}

module.exports = { sendSuccess, sendCreated, sendNoContent, sendPaginated };
