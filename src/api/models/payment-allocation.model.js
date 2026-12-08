'use strict';

const { ALLOCATION_KINDS, ALLOCATION_STATUSES, WITHHOLDING_TYPES } = require('../../constants/finance');

/**
 * Aplicación de un pago a una cuenta por cobrar o por pagar.
 * amount: moneda del documento · amountPayment: moneda del pago (0 en retenciones).
 */
module.exports = (sequelize, DataTypes) => {
  const PaymentAllocation = sequelize.define(
    'PaymentAllocation',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      paymentId: { type: DataTypes.UUID, allowNull: false, field: 'payment_id' },
      receivableId: { type: DataTypes.UUID, field: 'receivable_id' },
      payableId: { type: DataTypes.UUID, field: 'payable_id' },
      kind: { type: DataTypes.ENUM(...ALLOCATION_KINDS), allowNull: false, defaultValue: 'cash' },
      withholdingType: { type: DataTypes.ENUM(...WITHHOLDING_TYPES), field: 'withholding_type' },
      amount: { type: DataTypes.DECIMAL(18, 2), allowNull: false },
      exchangeRate: { type: DataTypes.DECIMAL(18, 6), allowNull: false, defaultValue: '1', field: 'exchange_rate' },
      amountPayment: { type: DataTypes.DECIMAL(18, 2), allowNull: false, field: 'amount_payment' },
      status: { type: DataTypes.ENUM(...ALLOCATION_STATUSES), allowNull: false, defaultValue: 'active' },
    },
    { tableName: 'payment_allocations' }
  );

  PaymentAllocation.associate = (models) => {
    PaymentAllocation.belongsTo(models.Payment, { foreignKey: 'paymentId', as: 'payment' });
    PaymentAllocation.belongsTo(models.Receivable, { foreignKey: 'receivableId', as: 'receivable' });
    PaymentAllocation.belongsTo(models.Payable, { foreignKey: 'payableId', as: 'payable' });
  };

  return PaymentAllocation;
};
