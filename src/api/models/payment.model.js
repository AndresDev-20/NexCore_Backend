'use strict';

const { PAYMENT_DIRECTIONS, PAYMENT_KINDS, PAYMENT_STATUSES } = require('../../constants/finance');

/** Pago: dinero que entra o sale de una cuenta financiera. Importes DECIMAL como texto. */
module.exports = (sequelize, DataTypes) => {
  const Payment = sequelize.define(
    'Payment',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      code: { type: DataTypes.STRING(20) },
      direction: { type: DataTypes.ENUM(...PAYMENT_DIRECTIONS), allowNull: false },
      kind: { type: DataTypes.ENUM(...PAYMENT_KINDS), allowNull: false, defaultValue: 'payment' },
      reversesPaymentId: { type: DataTypes.UUID, field: 'reverses_payment_id' },
      clientId: { type: DataTypes.UUID, field: 'client_id' },
      vendorId: { type: DataTypes.UUID, field: 'vendor_id' },
      financialAccountId: { type: DataTypes.UUID, allowNull: false, field: 'financial_account_id' },
      currencyCode: { type: DataTypes.CHAR(3), allowNull: false, field: 'currency_code' },
      paymentDate: { type: DataTypes.DATEONLY, allowNull: false, field: 'payment_date' },
      amount: { type: DataTypes.DECIMAL(18, 2), allowNull: false },
      amountAllocated: { type: DataTypes.DECIMAL(18, 2), allowNull: false, defaultValue: '0', field: 'amount_allocated' },
      exchangeRate: { type: DataTypes.DECIMAL(18, 6), field: 'exchange_rate' },
      amountBase: { type: DataTypes.DECIMAL(18, 2), field: 'amount_base' },
      paymentMethodId: { type: DataTypes.UUID, field: 'payment_method_id' },
      reference: { type: DataTypes.STRING(100) },
      notes: { type: DataTypes.STRING(1000) },
      status: { type: DataTypes.ENUM(...PAYMENT_STATUSES), allowNull: false, defaultValue: 'draft' },
      createdByUserId: { type: DataTypes.UUID, field: 'created_by_user_id' },
      confirmedAt: { type: DataTypes.DATE, field: 'confirmed_at' },
      confirmedByUserId: { type: DataTypes.UUID, field: 'confirmed_by_user_id' },
      voidedAt: { type: DataTypes.DATE, field: 'voided_at' },
      voidedByUserId: { type: DataTypes.UUID, field: 'voided_by_user_id' },
      voidReason: { type: DataTypes.STRING(500), field: 'void_reason' },
    },
    { tableName: 'payments' }
  );

  Payment.associate = (models) => {
    Payment.belongsTo(models.Client, { foreignKey: 'clientId', as: 'client' });
    Payment.belongsTo(models.Vendor, { foreignKey: 'vendorId', as: 'vendor' });
    Payment.belongsTo(models.FinancialAccount, { foreignKey: 'financialAccountId', as: 'account' });
    Payment.belongsTo(models.PaymentMethod, { foreignKey: 'paymentMethodId', as: 'paymentMethod' });
    Payment.belongsTo(models.Payment, { foreignKey: 'reversesPaymentId', as: 'reverses' });
    Payment.hasOne(models.Payment, { foreignKey: 'reversesPaymentId', as: 'reversal' });
    Payment.hasMany(models.PaymentAllocation, { foreignKey: 'paymentId', as: 'allocations' });
    Payment.belongsTo(models.User, { foreignKey: 'createdByUserId', as: 'createdBy' });
    Payment.belongsTo(models.User, { foreignKey: 'confirmedByUserId', as: 'confirmedBy' });
    Payment.belongsTo(models.User, { foreignKey: 'voidedByUserId', as: 'voidedBy' });
  };

  return Payment;
};
