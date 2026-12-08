'use strict';

const { TAX_ID_TYPES } = require('../../utils/tax-id');
const { VENDOR_STATUSES } = require('../../constants/finance');

/** Proveedor: a quién le paga Nexoon. */
module.exports = (sequelize, DataTypes) => {
  const Vendor = sequelize.define(
    'Vendor',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      name: { type: DataTypes.STRING(180), allowNull: false },
      tradeName: { type: DataTypes.STRING(120), field: 'trade_name' },
      taxIdType: { type: DataTypes.ENUM(...TAX_ID_TYPES), field: 'tax_id_type' },
      taxId: { type: DataTypes.STRING(40), field: 'tax_id' },
      taxIdDv: { type: DataTypes.CHAR(1), field: 'tax_id_dv' },
      countryCode: { type: DataTypes.CHAR(2), allowNull: false, defaultValue: 'CO', field: 'country_code' },
      city: { type: DataTypes.STRING(100) },
      email: { type: DataTypes.STRING(160) },
      phone: { type: DataTypes.STRING(30) },
      website: { type: DataTypes.STRING(200) },
      defaultCategoryId: { type: DataTypes.UUID, field: 'default_category_id' },
      status: { type: DataTypes.ENUM(...VENDOR_STATUSES), allowNull: false, defaultValue: 'active' },
      notes: { type: DataTypes.STRING(1000) },
      archivedAt: { type: DataTypes.DATE, field: 'archived_at' },
    },
    { tableName: 'vendors' }
  );

  Vendor.associate = (models) => {
    Vendor.belongsTo(models.Category, { foreignKey: 'defaultCategoryId', as: 'defaultCategory' });
  };

  return Vendor;
};
