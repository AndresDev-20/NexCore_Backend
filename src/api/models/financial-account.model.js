'use strict';

const { ACCOUNT_TYPES } = require('../../constants/finance');

/** Cuenta financiera (banco, caja, billetera): dónde está el dinero. Una moneda por cuenta. */
module.exports = (sequelize, DataTypes) => {
  const FinancialAccount = sequelize.define(
    'FinancialAccount',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      name: { type: DataTypes.STRING(100), allowNull: false },
      type: { type: DataTypes.ENUM(...ACCOUNT_TYPES), allowNull: false },
      currencyCode: { type: DataTypes.CHAR(3), allowNull: false, field: 'currency_code' },
      bankName: { type: DataTypes.STRING(100), field: 'bank_name' },
      accountLast4: { type: DataTypes.CHAR(4), field: 'account_last4' },
      // DECIMAL llega como string: nunca convertir a número de JavaScript.
      openingBalance: { type: DataTypes.DECIMAL(18, 2), allowNull: false, defaultValue: '0', field: 'opening_balance' },
      openingDate: { type: DataTypes.DATEONLY, allowNull: false, field: 'opening_date' },
      isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true, field: 'is_active' },
      notes: { type: DataTypes.STRING(500) },
    },
    { tableName: 'financial_accounts' }
  );

  return FinancialAccount;
};
