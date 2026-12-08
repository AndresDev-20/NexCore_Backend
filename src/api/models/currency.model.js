'use strict';

/** Moneda del catálogo global (ISO 4217). */
module.exports = (sequelize, DataTypes) => {
  const Currency = sequelize.define(
    'Currency',
    {
      code: {
        type: DataTypes.CHAR(3),
        primaryKey: true,
        validate: { is: /^[A-Z]{3}$/ },
      },
      name: { type: DataTypes.STRING(80), allowNull: false },
      symbol: { type: DataTypes.STRING(8), allowNull: false },
      decimals: {
        type: DataTypes.TINYINT.UNSIGNED,
        allowNull: false,
        defaultValue: 2,
        validate: { min: 0, max: 4 },
      },
    },
    { tableName: 'currencies' }
  );

  Currency.associate = (models) => {
    Currency.hasMany(models.CompanyCurrency, { foreignKey: 'currencyCode', as: 'companyCurrencies' });
  };

  return Currency;
};
