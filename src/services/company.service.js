'use strict';

/**
 * Datos y preferencias de la empresa del usuario.
 *
 * Reglas:
 * - Solo se modifica la empresa del usuario autenticado (company_id del token).
 * - slug, moneda base y estado no se cambian por API.
 * - Si el tipo de identificación es NIT, el dígito de verificación debe ser correcto.
 * - Cada cambio queda en auditoría con los valores anteriores y nuevos.
 */
const AppError = require('../utils/AppError');
const { sequelize, Company, CompanySetting } = require('../api/models');
const { isValidNit, nitCheckDigit } = require('../utils/nit');
const audit = require('./audit.service');

const COMPANY_FIELDS = [
  'name',
  'legalName',
  'taxIdType',
  'taxId',
  'taxIdDv',
  'countryCode',
  'address',
  'city',
  'phone',
  'email',
  'website',
  'timezone',
];

const SETTINGS_FIELDS = [
  'defaultPaymentTermsDays',
  'fiscalYearStartMonth',
  'licenseGraceDays',
  'projectCodePrefix',
  'contractCodePrefix',
  'receivableCodePrefix',
  'payableCodePrefix',
];

function serializeCompany(company) {
  return {
    id: company.id,
    name: company.name,
    slug: company.slug,
    legalName: company.legalName,
    taxIdType: company.taxIdType,
    taxId: company.taxId,
    taxIdDv: company.taxIdDv,
    countryCode: company.countryCode,
    address: company.address,
    city: company.city,
    phone: company.phone,
    email: company.email,
    website: company.website,
    baseCurrency: company.baseCurrency,
    timezone: company.timezone,
    status: company.status,
    updatedAt: company.updatedAt,
  };
}

function serializeSettings(settings) {
  return Object.fromEntries([...SETTINGS_FIELDS, 'updatedAt'].map((field) => [field, settings[field]]));
}

function pick(source, fields) {
  return Object.fromEntries(fields.filter((f) => source[f] !== undefined).map((f) => [f, source[f]]));
}

/** Valida la identificación tributaria con los valores finales (actuales + cambios). */
function assertTaxId(merged) {
  if (merged.taxIdType !== 'NIT' || !merged.taxId) return;

  const expected = nitCheckDigit(merged.taxId);
  if (merged.taxIdDv == null || merged.taxIdDv === '') {
    throw AppError.validation([
      { field: 'taxIdDv', location: 'body', message: `Falta el dígito de verificación (para este NIT es ${expected})` },
    ]);
  }
  if (!isValidNit(merged.taxId, merged.taxIdDv)) {
    throw AppError.validation([
      { field: 'taxIdDv', location: 'body', message: `El dígito de verificación no corresponde al NIT (debería ser ${expected})` },
    ]);
  }
}

async function loadSettings(companyId, transaction) {
  // Si por algún motivo no existen (empresa nueva), se crean con los valores por defecto.
  const [settings] = await CompanySetting.findOrCreate({
    where: { companyId },
    defaults: { companyId },
    transaction,
  });
  return settings;
}

async function getCompany(companyId) {
  const company = await Company.findByPk(companyId);
  if (!company) throw AppError.notFound('Empresa no encontrada');
  return serializeCompany(company);
}

async function updateCompany(companyId, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const company = await Company.findByPk(companyId, { lock: transaction.LOCK.UPDATE, transaction });
    if (!company) throw AppError.notFound('Empresa no encontrada');

    const changes = pick(data, COMPANY_FIELDS);
    const before = pick(company.get(), COMPANY_FIELDS);
    const merged = { ...before, ...changes };

    // Si deja de ser NIT, el dígito de verificación no aplica.
    if (merged.taxIdType !== 'NIT' && changes.taxIdType !== undefined) changes.taxIdDv = null;
    assertTaxId({ ...merged, ...changes });

    const diff = audit.diffValues(before, { ...before, ...changes }, Object.keys(changes));
    if (!diff) return serializeCompany(company);

    await company.update(changes, { transaction });
    await audit.record(
      { ...actor, action: 'company.updated', entityType: 'company', entityId: company.id, ...diff },
      transaction
    );
    return serializeCompany(company);
  });
}

async function getSettings(companyId) {
  return serializeSettings(await loadSettings(companyId));
}

async function updateSettings(companyId, data, actor) {
  return sequelize.transaction(async (transaction) => {
    await loadSettings(companyId, transaction);
    const settings = await CompanySetting.findByPk(companyId, { lock: transaction.LOCK.UPDATE, transaction });

    const changes = pick(data, SETTINGS_FIELDS);
    const before = pick(settings.get(), SETTINGS_FIELDS);
    const diff = audit.diffValues(before, { ...before, ...changes }, Object.keys(changes));
    if (!diff) return serializeSettings(settings);

    await settings.update(changes, { transaction });
    await audit.record(
      { ...actor, action: 'company_settings.updated', entityType: 'company_settings', entityId: companyId, ...diff },
      transaction
    );
    return serializeSettings(settings);
  });
}

module.exports = { getCompany, updateCompany, getSettings, updateSettings };
