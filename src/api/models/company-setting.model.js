'use strict';

/** Preferencias de una empresa (1 a 1 con Company). */
module.exports = (sequelize, DataTypes) => {
  const prefix = (field) => ({
    type: DataTypes.STRING(10),
    allowNull: false,
    field,
    validate: { is: /^[A-Z0-9]{1,8}-?$/ },
  });

  const CompanySetting = sequelize.define(
    'CompanySetting',
    {
      companyId: {
        type: DataTypes.UUID,
        primaryKey: true,
        field: 'company_id',
      },
      defaultPaymentTermsDays: {
        type: DataTypes.SMALLINT.UNSIGNED,
        allowNull: false,
        defaultValue: 30,
        field: 'default_payment_terms_days',
        validate: { min: 0, max: 365 },
      },
      fiscalYearStartMonth: {
        type: DataTypes.TINYINT.UNSIGNED,
        allowNull: false,
        defaultValue: 1,
        field: 'fiscal_year_start_month',
        validate: { min: 1, max: 12 },
      },
      // Días de gracia desde el vencimiento de un cobro antes de suspender una licencia (Fase 23).
      licenseGraceDays: {
        type: DataTypes.SMALLINT.UNSIGNED,
        allowNull: false,
        defaultValue: 10,
        field: 'license_grace_days',
        validate: { min: 0, max: 90 },
      },
      projectCodePrefix: { ...prefix('project_code_prefix'), defaultValue: 'PRJ-' },
      contractCodePrefix: { ...prefix('contract_code_prefix'), defaultValue: 'CTR-' },
      receivableCodePrefix: { ...prefix('receivable_code_prefix'), defaultValue: 'CXC-' },
      payableCodePrefix: { ...prefix('payable_code_prefix'), defaultValue: 'CXP-' },
    },
    { tableName: 'company_settings' }
  );

  CompanySetting.associate = (models) => {
    CompanySetting.belongsTo(models.Company, { foreignKey: 'companyId', as: 'company' });
  };

  return CompanySetting;
};
