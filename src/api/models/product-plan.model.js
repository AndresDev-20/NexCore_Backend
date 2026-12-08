'use strict';

const { PLAN_CODES } = require('../../constants/products');
const { SERVICE_BILLING_CYCLES } = require('../../constants/contracts');

/** Precio de un plan de un producto (por periodicidad y moneda). Importes DECIMAL como texto. */
module.exports = (sequelize, DataTypes) => {
  const ProductPlan = sequelize.define(
    'ProductPlan',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      productId: { type: DataTypes.UUID, allowNull: false, field: 'product_id' },
      planCode: { type: DataTypes.ENUM(...PLAN_CODES), allowNull: false, field: 'plan_code' },
      billingCycle: { type: DataTypes.ENUM(...SERVICE_BILLING_CYCLES), allowNull: false, field: 'billing_cycle' },
      currencyCode: { type: DataTypes.CHAR(3), allowNull: false, field: 'currency_code' },
      subtotal: { type: DataTypes.DECIMAL(18, 2), allowNull: false },
      taxAmount: { type: DataTypes.DECIMAL(18, 2), allowNull: false, defaultValue: '0', field: 'tax_amount' },
      categoryId: { type: DataTypes.UUID, allowNull: false, field: 'category_id' },
      isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true, field: 'is_active' },
      notes: { type: DataTypes.STRING(500) },
    },
    { tableName: 'product_plans' }
  );

  ProductPlan.associate = (models) => {
    ProductPlan.belongsTo(models.Product, { foreignKey: 'productId', as: 'product' });
    ProductPlan.belongsTo(models.Category, { foreignKey: 'categoryId', as: 'category' });
  };

  return ProductPlan;
};
