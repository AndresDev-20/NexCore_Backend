'use strict';

/** Precio por kilo recogido de NexCoffe (Fase 35), vigente desde una fecha. */
module.exports = (sequelize, DataTypes) => {
  const CoffeePickingPrice = sequelize.define(
    'CoffeePickingPrice',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      effectiveFrom: { type: DataTypes.DATEONLY, allowNull: false, field: 'effective_from' },
      pricePerKg: { type: DataTypes.DECIMAL(12, 2), allowNull: false, field: 'price_per_kg' },
      notes: { type: DataTypes.STRING(300) },
      createdByUserId: { type: DataTypes.UUID, field: 'created_by_user_id' },
    },
    { tableName: 'coffee_picking_prices' }
  );

  CoffeePickingPrice.associate = (models) => {
    CoffeePickingPrice.belongsTo(models.User, { foreignKey: 'createdByUserId', as: 'createdBy' });
  };

  return CoffeePickingPrice;
};
