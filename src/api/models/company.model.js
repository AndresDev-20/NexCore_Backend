'use strict';

/** Empresa (tenant). */
module.exports = (sequelize, DataTypes) => {
  const Company = sequelize.define(
    'Company',
    {
      id: {
        type: DataTypes.UUID,
        defaultValue: DataTypes.UUIDV4,
        primaryKey: true,
      },
      name: {
        type: DataTypes.STRING(120),
        allowNull: false,
        validate: { notEmpty: true, len: [2, 120] },
      },
      slug: {
        type: DataTypes.STRING(60),
        allowNull: false,
        unique: true,
        validate: { is: /^[a-z0-9]+(?:-[a-z0-9]+)*$/ },
      },
      legalName: { type: DataTypes.STRING(180), field: 'legal_name' },
      taxIdType: {
        type: DataTypes.ENUM('NIT', 'CC', 'CE', 'RUT', 'PASSPORT', 'OTHER'),
        field: 'tax_id_type',
      },
      taxId: { type: DataTypes.STRING(40), field: 'tax_id' },
      taxIdDv: { type: DataTypes.CHAR(1), field: 'tax_id_dv' },
      countryCode: {
        type: DataTypes.CHAR(2),
        allowNull: false,
        defaultValue: 'CO',
        field: 'country_code',
        validate: { is: /^[A-Z]{2}$/ },
      },
      address: { type: DataTypes.STRING(200) },
      city: { type: DataTypes.STRING(100) },
      phone: { type: DataTypes.STRING(30) },
      email: { type: DataTypes.STRING(160), validate: { isEmail: true } },
      website: { type: DataTypes.STRING(200) },
      baseCurrency: {
        type: DataTypes.CHAR(3),
        allowNull: false,
        defaultValue: 'COP',
        field: 'base_currency',
        validate: { is: /^[A-Z]{3}$/ },
      },
      timezone: {
        type: DataTypes.STRING(60),
        allowNull: false,
        defaultValue: 'America/Bogota',
      },
      status: {
        type: DataTypes.ENUM('active', 'suspended'),
        allowNull: false,
        defaultValue: 'active',
      },
    },
    { tableName: 'companies' }
  );

  Company.associate = (models) => {
    Company.hasMany(models.User, { foreignKey: 'companyId', as: 'users' });
    Company.hasMany(models.Role, { foreignKey: 'companyId', as: 'roles' });
    Company.hasOne(models.CompanySetting, { foreignKey: 'companyId', as: 'settings' });
  };

  return Company;
};
