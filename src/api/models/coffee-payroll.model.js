'use strict';

const { PAYROLL_FUNDING_SOURCES, PAYROLL_KINDS, INVESTMENT_STATUSES } = require('../../constants/coffee');

/**
 * Planilla de NexCoffe (Fase 35): el pago de una semana de pesajes a uno o
 * varios recolectores. Si sale de una cuenta de NexCore baja su saldo (no es
 * gasto de Nexoon). Anular crea el compensatorio y libera los pesajes.
 */
module.exports = (sequelize, DataTypes) => {
  const CoffeePayroll = sequelize.define(
    'CoffeePayroll',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      code: { type: DataTypes.STRING(20) },
      kind: { type: DataTypes.ENUM(...PAYROLL_KINDS), allowNull: false, defaultValue: 'payroll' },
      reversesPayrollId: { type: DataTypes.UUID, field: 'reverses_payroll_id' },
      weekStart: { type: DataTypes.DATEONLY, allowNull: false, field: 'week_start' },
      weekEnd: { type: DataTypes.DATEONLY, allowNull: false, field: 'week_end' },
      payDate: { type: DataTypes.DATEONLY, allowNull: false, field: 'pay_date' },
      kilos: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
      pickers: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: false },
      breakdown: { type: DataTypes.JSON, allowNull: false },
      fundingSource: { type: DataTypes.ENUM(...PAYROLL_FUNDING_SOURCES), allowNull: false, field: 'funding_source' },
      financialAccountId: { type: DataTypes.UUID, field: 'financial_account_id' },
      fundingNote: { type: DataTypes.STRING(200), field: 'funding_note' },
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
    { tableName: 'coffee_payrolls' }
  );

  CoffeePayroll.associate = (models) => {
    CoffeePayroll.belongsTo(models.FinancialAccount, { foreignKey: 'financialAccountId', as: 'account' });
    CoffeePayroll.hasMany(models.CoffeeWeighing, { foreignKey: 'payrollId', as: 'weighings' });
    CoffeePayroll.belongsTo(models.CoffeePayroll, { foreignKey: 'reversesPayrollId', as: 'reverses' });
    CoffeePayroll.hasOne(models.CoffeePayroll, { foreignKey: 'reversesPayrollId', as: 'reversal' });
    CoffeePayroll.belongsTo(models.User, { foreignKey: 'createdByUserId', as: 'createdBy' });
    CoffeePayroll.belongsTo(models.User, { foreignKey: 'voidedByUserId', as: 'voidedBy' });
  };

  return CoffeePayroll;
};
