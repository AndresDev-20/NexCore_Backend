'use strict';

/**
 * Aislamiento por empresa (multiempresa).
 *
 * Regla: toda consulta a una tabla de negocio debe filtrar por la empresa del
 * usuario autenticado. El company_id sale SIEMPRE de req.auth (del token
 * verificado + base de datos), nunca del body, la URL ni los query params.
 *
 *   const where = tenantWhere(companyId, { status: 'active' });
 *   const client = await findInCompany(Client, companyId, id);
 */
const AppError = require('./AppError');

/** Agrega el filtro de empresa a un `where`. El company_id del llamador siempre gana. */
function tenantWhere(companyId, where = {}) {
  if (!companyId) throw new Error('tenantWhere() requiere companyId');
  return { ...where, companyId };
}

/**
 * Busca un registro por id DENTRO de la empresa.
 * Si existe pero es de otra empresa responde 404 (no 403), para no revelar
 * que el registro existe.
 */
async function findInCompany(Model, companyId, id, options = {}) {
  const { notFoundMessage = 'Registro no encontrado', where = {}, ...queryOptions } = options;
  const record = await Model.findOne({
    ...queryOptions,
    where: tenantWhere(companyId, { ...where, id }),
  });
  if (!record) throw AppError.notFound(notFoundMessage);
  return record;
}

module.exports = { tenantWhere, findInCompany };
