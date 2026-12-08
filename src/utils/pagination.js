'use strict';

/** Límites de paginación compartidos por todos los listados. */
const PAGINATION = Object.freeze({
  DEFAULT_PAGE: 1,
  DEFAULT_LIMIT: 20,
  MAX_LIMIT: 100,
});

/**
 * Convierte page/limit (ya validados) en las opciones de Sequelize.
 *   const { limit, offset } = getPagination(req.validated);
 *   Model.findAndCountAll({ where, limit, offset });
 */
function getPagination({ page = PAGINATION.DEFAULT_PAGE, limit = PAGINATION.DEFAULT_LIMIT } = {}) {
  const safePage = Math.max(1, Number.parseInt(page, 10) || PAGINATION.DEFAULT_PAGE);
  const safeLimit = Math.min(
    PAGINATION.MAX_LIMIT,
    Math.max(1, Number.parseInt(limit, 10) || PAGINATION.DEFAULT_LIMIT)
  );
  return { page: safePage, limit: safeLimit, offset: (safePage - 1) * safeLimit };
}

/** Metadatos estándar de un listado paginado. */
function buildPaginationMeta({ total, page, limit }) {
  const totalPages = total === 0 ? 0 : Math.ceil(total / limit);
  return {
    page,
    limit,
    total,
    totalPages,
    hasNextPage: page < totalPages,
    hasPrevPage: page > 1,
  };
}

module.exports = { PAGINATION, getPagination, buildPaginationMeta };
