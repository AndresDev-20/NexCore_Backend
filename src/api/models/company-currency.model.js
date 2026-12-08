'use strict';

/** Moneda habilitada (o deshabilitada) para una empresa. */
module.exports = (sequelize, DataTypes) => {
  const CompanyCurrency = sequelize.define(
    'CompanyCurrency',
    {
      companyId: { type: DataTypes.UUID, primaryKey: true, field: 'company_id' },
      currencyCode: { type: DataTypes.CHAR(3), primaryKey: true, field: 'currency_code' },
      isActive: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: true,
        field: 'is_active',
      },
    },
    { tableName: 'company_currencies' }
  );

  CompanyCurrency.associate = (models) => {
    CompanyCurrency.belongsTo(models.Currency, { foreignKey: 'currencyCode', as: 'currency' });
    CompanyCurrency.belongsTo(models.Company, { foreignKey: 'companyId', as: 'company' });
  };

  return CompanyCurrency;
};
