'use strict';

const { SALE_UNITS, SALE_DESTINATIONS, SALE_KINDS, INVESTMENT_STATUSES } = require('../../constants/coffee');

/**
 * Venta de café pergamino seco de NexCoffe (Fase 35), por kilo, arroba o
 * carga. Si entra a una cuenta de NexCore sube su saldo (no es ingreso de
 * Nexoon). Anular crea el compensatorio.
 */
module.exports = (sequelize, DataTypes) => {
  const CoffeeSale = sequelize.define(
    'CoffeeSale',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      code: { type: DataTypes.STRING(20) },
      kind: { type: DataTypes.ENUM(...SALE_KINDS), allowNull: false, defaultValue: 'sale' },
      reversesSaleId: { type: DataTypes.UUID, field: 'reverses_sale_id' },
      saleDate: { type: DataTypes.DATEONLY, allowNull: false, field: 'sale_date' },
      buyer: { type: DataTypes.STRING(150), allowNull: false },
      quantity: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
      quantityUnit: { type: DataTypes.ENUM(...SALE_UNITS), allowNull: false, field: 'quantity_unit' },
      kilos: { type: DataTypes.DECIMAL(14, 3), allowNull: false },
      priceUnit: { type: DataTypes.ENUM(...SALE_UNITS), allowNull: false, field: 'price_unit' },
      unitPrice: { type: DataTypes.DECIMAL(14, 2), allowNull: false, field: 'unit_price' },
      grossAmount: { type: DataTypes.DECIMAL(18, 2), allowNull: false, field: 'gross_amount' },
      deductions: { type: DataTypes.DECIMAL(18, 2), allowNull: false, defaultValue: '0' },
      deductionNote: { type: DataTypes.STRING(200), field: 'deduction_note' },
      destination: { type: DataTypes.ENUM(...SALE_DESTINATIONS), allowNull: false },
      financialAccountId: { type: DataTypes.UUID, field: 'financial_account_id' },
      destinationNote: { type: DataTypes.STRING(200), field: 'destination_note' },
      currencyCode: { type: DataTypes.CHAR(3), allowNull: false, field: 'currency_code' },
      amount: { type: DataTypes.DECIMAL(18, 2), allowNull: false },
      amountBase: { type: DataTypes.DECIMAL(18, 2), allowNull: false, field: 'amount_base' },
      notes: { type: DataTypes.STRING(1000) },
      status: { type: DataTypes.ENUM(...INVESTMENT_STATUSES), allowNull: false, defaultValue: 'confirmed' },
      createdByUserId: { type: DataTypes.UUID, field: 'created_by_user_id' },
      voidedAt: { type: DataTypes.DATE, field: 'voided_at' },
      voidedByUserId: { type: DataTypes.UUID, field: 'voided_by_user_id' },
      voidReason: { type: DataTypes.STRING(500), field: 'void_reason' },
    },
    { tableName: 'coffee_sales' }
  );

  CoffeeSale.associate = (models) => {
    CoffeeSale.belongsTo(models.FinancialAccount, { foreignKey: 'financialAccountId', as: 'account' });
    CoffeeSale.belongsTo(models.CoffeeSale, { foreignKey: 'reversesSaleId', as: 'reverses' });
    CoffeeSale.hasOne(models.CoffeeSale, { foreignKey: 'reversesSaleId', as: 'reversal' });
    CoffeeSale.belongsTo(models.User, { foreignKey: 'createdByUserId', as: 'createdBy' });
    CoffeeSale.belongsTo(models.User, { foreignKey: 'voidedByUserId', as: 'voidedBy' });
  };

  return CoffeeSale;
};
