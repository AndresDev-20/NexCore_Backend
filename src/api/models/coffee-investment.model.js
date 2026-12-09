'use strict';

const { ACTIVITY_TYPES, UNITS, FUNDING_SOURCES, INVESTMENT_KINDS, INVESTMENT_STATUSES } = require('../../constants/coffee');

/**
 * Inversión en el cultivo de NexCoffe (Fase 34): abono, limpia, fumigación…
 * Si sale de una cuenta de NexCore baja su saldo (no es gasto de Nexoon).
 * Importes DECIMAL como texto.
 */
module.exports = (sequelize, DataTypes) => {
  const CoffeeInvestment = sequelize.define(
    'CoffeeInvestment',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      code: { type: DataTypes.STRING(20) },
      kind: { type: DataTypes.ENUM(...INVESTMENT_KINDS), allowNull: false, defaultValue: 'investment' },
      reversesInvestmentId: { type: DataTypes.UUID, field: 'reverses_investment_id' },
      lotId: { type: DataTypes.UUID, field: 'lot_id' },
      activityType: { type: DataTypes.ENUM(...ACTIVITY_TYPES), allowNull: false, field: 'activity_type' },
      investmentDate: { type: DataTypes.DATEONLY, allowNull: false, field: 'investment_date' },
      description: { type: DataTypes.STRING(300), allowNull: false },
      product: { type: DataTypes.STRING(150) },
      quantity: { type: DataTypes.DECIMAL(14, 3) },
      unit: { type: DataTypes.ENUM(...UNITS) },
      fundingSource: { type: DataTypes.ENUM(...FUNDING_SOURCES), allowNull: false, field: 'funding_source' },
      financialAccountId: { type: DataTypes.UUID, field: 'financial_account_id' },
      fundingNote: { type: DataTypes.STRING(200), field: 'funding_note' },
      currencyCode: { type: DataTypes.CHAR(3), allowNull: false, field: 'currency_code' },
      amount: { type: DataTypes.DECIMAL(18, 2), allowNull: false },
      exchangeRate: { type: DataTypes.DECIMAL(18, 6), allowNull: false, defaultValue: '1', field: 'exchange_rate' },
      amountBase: { type: DataTypes.DECIMAL(18, 2), allowNull: false, field: 'amount_base' },
      notes: { type: DataTypes.STRING(1000) },
      status: { type: DataTypes.ENUM(...INVESTMENT_STATUSES), allowNull: false, defaultValue: 'confirmed' },
      createdByUserId: { type: DataTypes.UUID, field: 'created_by_user_id' },
      voidedAt: { type: DataTypes.DATE, field: 'voided_at' },
      voidedByUserId: { type: DataTypes.UUID, field: 'voided_by_user_id' },
      voidReason: { type: DataTypes.STRING(500), field: 'void_reason' },
    },
    { tableName: 'coffee_investments' }
  );

  CoffeeInvestment.associate = (models) => {
    CoffeeInvestment.belongsTo(models.CoffeeLot, { foreignKey: 'lotId', as: 'lot' });
    CoffeeInvestment.belongsTo(models.FinancialAccount, { foreignKey: 'financialAccountId', as: 'account' });
    CoffeeInvestment.belongsTo(models.CoffeeInvestment, { foreignKey: 'reversesInvestmentId', as: 'reverses' });
    CoffeeInvestment.hasOne(models.CoffeeInvestment, { foreignKey: 'reversesInvestmentId', as: 'reversal' });
    CoffeeInvestment.belongsTo(models.User, { foreignKey: 'createdByUserId', as: 'createdBy' });
    CoffeeInvestment.belongsTo(models.User, { foreignKey: 'voidedByUserId', as: 'voidedBy' });
  };

  return CoffeeInvestment;
};
