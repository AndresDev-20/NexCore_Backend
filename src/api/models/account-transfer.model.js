'use strict';

/** Traslado de dinero propio entre dos cuentas financieras. Importes DECIMAL como texto. */
module.exports = (sequelize, DataTypes) => {
  const AccountTransfer = sequelize.define(
    'AccountTransfer',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      code: { type: DataTypes.STRING(20) },
      kind: { type: DataTypes.ENUM('transfer', 'reversal'), allowNull: false, defaultValue: 'transfer' },
      reversesTransferId: { type: DataTypes.UUID, field: 'reverses_transfer_id' },
      fromAccountId: { type: DataTypes.UUID, allowNull: false, field: 'from_account_id' },
      toAccountId: { type: DataTypes.UUID, allowNull: false, field: 'to_account_id' },
      transferDate: { type: DataTypes.DATEONLY, allowNull: false, field: 'transfer_date' },
      amountFrom: { type: DataTypes.DECIMAL(18, 2), allowNull: false, field: 'amount_from' },
      amountTo: { type: DataTypes.DECIMAL(18, 2), allowNull: false, field: 'amount_to' },
      exchangeRate: { type: DataTypes.DECIMAL(18, 6), allowNull: false, defaultValue: '1', field: 'exchange_rate' },
      reference: { type: DataTypes.STRING(100) },
      notes: { type: DataTypes.STRING(1000) },
      status: { type: DataTypes.ENUM('confirmed', 'void'), allowNull: false, defaultValue: 'confirmed' },
      createdByUserId: { type: DataTypes.UUID, field: 'created_by_user_id' },
      voidedAt: { type: DataTypes.DATE, field: 'voided_at' },
      voidedByUserId: { type: DataTypes.UUID, field: 'voided_by_user_id' },
      voidReason: { type: DataTypes.STRING(500), field: 'void_reason' },
    },
    { tableName: 'account_transfers' }
  );

  AccountTransfer.associate = (models) => {
    AccountTransfer.belongsTo(models.FinancialAccount, { foreignKey: 'fromAccountId', as: 'fromAccount' });
    AccountTransfer.belongsTo(models.FinancialAccount, { foreignKey: 'toAccountId', as: 'toAccount' });
    AccountTransfer.belongsTo(models.AccountTransfer, { foreignKey: 'reversesTransferId', as: 'reverses' });
    AccountTransfer.hasOne(models.AccountTransfer, { foreignKey: 'reversesTransferId', as: 'reversal' });
    AccountTransfer.belongsTo(models.User, { foreignKey: 'createdByUserId', as: 'createdBy' });
    AccountTransfer.belongsTo(models.User, { foreignKey: 'voidedByUserId', as: 'voidedBy' });
  };

  return AccountTransfer;
};
