'use strict';

/**
 * Retiro del dueño: gasto personal pagado con dinero de una cuenta (Fase 31).
 * Baja el saldo; no es gasto del negocio. Importes DECIMAL como texto.
 */
module.exports = (sequelize, DataTypes) => {
  const OwnerWithdrawal = sequelize.define(
    'OwnerWithdrawal',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      code: { type: DataTypes.STRING(20) },
      kind: { type: DataTypes.ENUM('withdrawal', 'reversal'), allowNull: false, defaultValue: 'withdrawal' },
      reversesWithdrawalId: { type: DataTypes.UUID, field: 'reverses_withdrawal_id' },
      financialAccountId: { type: DataTypes.UUID, allowNull: false, field: 'financial_account_id' },
      categoryId: { type: DataTypes.UUID, field: 'category_id' },
      withdrawalDate: { type: DataTypes.DATEONLY, allowNull: false, field: 'withdrawal_date' },
      currencyCode: { type: DataTypes.CHAR(3), allowNull: false, field: 'currency_code' },
      amount: { type: DataTypes.DECIMAL(18, 2), allowNull: false },
      exchangeRate: { type: DataTypes.DECIMAL(18, 6), allowNull: false, defaultValue: '1', field: 'exchange_rate' },
      amountBase: { type: DataTypes.DECIMAL(18, 2), allowNull: false, field: 'amount_base' },
      description: { type: DataTypes.STRING(300), allowNull: false },
      notes: { type: DataTypes.STRING(1000) },
      status: { type: DataTypes.ENUM('confirmed', 'void'), allowNull: false, defaultValue: 'confirmed' },
      createdByUserId: { type: DataTypes.UUID, field: 'created_by_user_id' },
      voidedAt: { type: DataTypes.DATE, field: 'voided_at' },
      voidedByUserId: { type: DataTypes.UUID, field: 'voided_by_user_id' },
      voidReason: { type: DataTypes.STRING(500), field: 'void_reason' },
    },
    { tableName: 'owner_withdrawals' }
  );

  OwnerWithdrawal.associate = (models) => {
    OwnerWithdrawal.belongsTo(models.FinancialAccount, { foreignKey: 'financialAccountId', as: 'account' });
    OwnerWithdrawal.belongsTo(models.Category, { foreignKey: 'categoryId', as: 'category' });
    OwnerWithdrawal.belongsTo(models.OwnerWithdrawal, { foreignKey: 'reversesWithdrawalId', as: 'reverses' });
    OwnerWithdrawal.hasOne(models.OwnerWithdrawal, { foreignKey: 'reversesWithdrawalId', as: 'reversal' });
    OwnerWithdrawal.belongsTo(models.User, { foreignKey: 'createdByUserId', as: 'createdBy' });
    OwnerWithdrawal.belongsTo(models.User, { foreignKey: 'voidedByUserId', as: 'voidedBy' });
  };

  return OwnerWithdrawal;
};
