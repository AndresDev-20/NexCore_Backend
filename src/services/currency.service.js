'use strict';

/**
 * Monedas de la empresa.
 *
 * Reglas:
 * - Solo se aceptan códigos ISO 4217. El catálogo global se completa solo
 *   cuando una empresa activa una moneda nueva (nombre, símbolo y decimales
 *   oficiales vía Intl).
 * - La moneda base de la empresa no se puede desactivar.
 * - Desactivar una moneda no borra su historial de tasas.
 */
const AppError = require('../utils/AppError');
const { sequelize, Company, Currency, CompanyCurrency } = require('../api/models');
const { currencyInfo, isoCatalog } = require('../utils/currency-info');
const audit = require('./audit.service');

async function getBaseCurrency(companyId, transaction) {
  const company = await Company.findByPk(companyId, {
    attributes: ['id', 'baseCurrency', 'timezone'],
    transaction,
  });
  if (!company) throw AppError.notFound('Empresa no encontrada');
  return company;
}

function serialize(row, baseCurrency) {
  return {
    code: row.currency.code,
    name: row.currency.name,
    symbol: row.currency.symbol,
    decimals: row.currency.decimals,
    isActive: row.isActive,
    isBase: row.currency.code === baseCurrency,
  };
}

/** Monedas configuradas en la empresa: la base primero, luego por código. */
async function listCompanyCurrencies(companyId) {
  const { baseCurrency } = await getBaseCurrency(companyId);
  const rows = await CompanyCurrency.findAll({
    where: { companyId },
    include: [{ model: Currency, as: 'currency' }],
  });
  return rows
    .map((row) => serialize(row, baseCurrency))
    .sort((a, b) => Number(b.isBase) - Number(a.isBase) || a.code.localeCompare(b.code));
}

/** Catálogo ISO completo (para el selector "agregar moneda"). */
function listCatalog() {
  return isoCatalog().sort((a, b) => a.name.localeCompare(b.name, 'es'));
}

/** Activa o desactiva una moneda para la empresa (la agrega si es nueva). */
async function setCurrencyActive(companyId, rawCode, isActive, actor) {
  const code = String(rawCode).toUpperCase();
  const info = currencyInfo(code);
  if (!info) throw AppError.notFound(`La moneda ${code} no existe en el estándar ISO 4217`);

  return sequelize.transaction(async (transaction) => {
    const { baseCurrency } = await getBaseCurrency(companyId, transaction);

    if (code === baseCurrency && !isActive) {
      throw AppError.conflict(`${code} es la moneda base de la empresa y no se puede desactivar`);
    }

    await Currency.findOrCreate({ where: { code }, defaults: info, transaction });

    let row = await CompanyCurrency.findOne({
      where: { companyId, currencyCode: code },
      lock: transaction.LOCK.UPDATE,
      transaction,
    });

    const wasActive = row ? row.isActive : null;
    if (wasActive === isActive) {
      await row.reload({ include: [{ model: Currency, as: 'currency' }], transaction });
      return serialize(row, baseCurrency);
    }

    if (row) {
      await row.update({ isActive }, { transaction });
    } else {
      row = await CompanyCurrency.create({ companyId, currencyCode: code, isActive }, { transaction });
    }

    await audit.record(
      {
        ...actor,
        action: isActive ? 'currency.enabled' : 'currency.disabled',
        entityType: 'currency',
        entityId: code,
        oldValues: wasActive === null ? null : { isActive: wasActive },
        newValues: { isActive },
      },
      transaction
    );

    await row.reload({ include: [{ model: Currency, as: 'currency' }], transaction });
    return serialize(row, baseCurrency);
  });
}

/** Lanza 422 si la moneda no está activa en la empresa. */
async function assertActiveCurrency(companyId, code, transaction) {
  const row = await CompanyCurrency.findOne({
    where: { companyId, currencyCode: code, isActive: true },
    transaction,
  });
  if (!row) {
    throw AppError.validation([
      { field: 'currencyCode', location: 'body', message: `La moneda ${code} no está activa en la empresa` },
    ]);
  }
}

module.exports = {
  listCompanyCurrencies,
  listCatalog,
  setCurrencyActive,
  assertActiveCurrency,
  getBaseCurrency,
};
