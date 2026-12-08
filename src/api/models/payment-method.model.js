'use strict';

/** Método de pago (cómo se paga). */
module.exports = (sequelize, DataTypes) => {
  const PaymentMethod = sequelize.define(
    'PaymentMethod',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      name: {
        type: DataTypes.STRING(60),
        allowNull: false,
        validate: { notEmpty: true, len: [2, 60] },
      },
      type: {
        type: DataTypes.ENUM('bank_transfer', 'cash', 'card', 'digital_wallet', 'online_payment', 'other'),
        allowNull: false,
      },
      description: { type: DataTypes.STRING(255) },
      isSystem: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'is_system' },
      isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true, field: 'is_active' },
      sortOrder: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: false, defaultValue: 0, field: 'sort_order' },
    },
    { tableName: 'payment_methods' }
  );

  return PaymentMethod;
};
