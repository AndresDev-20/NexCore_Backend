'use strict';

/**
 * Tasa de cambio: 1 unidad de `currencyCode` = `rate` unidades de `baseCurrency`
 * desde `effectiveDate`. `rate` llega como string (DECIMAL) para no perder precisión.
 */
module.exports = (sequelize, DataTypes) => {
  const ExchangeRate = sequelize.define(
    'ExchangeRate',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      currencyCode: { type: DataTypes.CHAR(3), allowNull: false, field: 'currency_code' },
      baseCurrency: { type: DataTypes.CHAR(3), allowNull: false, field: 'base_currency' },
      rate: { type: DataTypes.DECIMAL(18, 6), allowNull: false },
      effectiveDate: { type: DataTypes.DATEONLY, allowNull: false, field: 'effective_date' },
      source: {
        type: DataTypes.ENUM('manual', 'api'),
        allowNull: false,
        defaultValue: 'manual',
      },
      notes: { type: DataTypes.STRING(255) },
      createdBy: { type: DataTypes.UUID, field: 'created_by' },
      updatedBy: { type: DataTypes.UUID, field: 'updated_by' },
    },
    {
      tableName: 'exchange_rates',
      indexes: [
        {
          unique: true,
          fields: ['company_id', 'currency_code', 'effective_date'],
          name: 'exchange_rates_company_currency_date_unique',
        },
      ],
    }
  );

  ExchangeRate.associate = (models) => {
    ExchangeRate.belongsTo(models.Currency, { foreignKey: 'currencyCode', as: 'currency' });
    ExchangeRate.belongsTo(models.User, { foreignKey: 'createdBy', as: 'creator' });
    ExchangeRate.belongsTo(models.User, { foreignKey: 'updatedBy', as: 'updater' });
  };

  return ExchangeRate;
};
