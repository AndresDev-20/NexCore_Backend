'use strict';

/** Entrada a la bodega de NexCoffe (Fase 35): kilos de pergamino seco que salieron del beneficio y secado. */
module.exports = (sequelize, DataTypes) => {
  const CoffeeDryBatch = sequelize.define(
    'CoffeeDryBatch',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      code: { type: DataTypes.STRING(20), allowNull: false },
      producedOn: { type: DataTypes.DATEONLY, allowNull: false, field: 'produced_on' },
      kilos: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
      cherryKilos: { type: DataTypes.DECIMAL(12, 2), field: 'cherry_kilos' },
      lotId: { type: DataTypes.UUID, field: 'lot_id' },
      notes: { type: DataTypes.STRING(500) },
      createdByUserId: { type: DataTypes.UUID, field: 'created_by_user_id' },
    },
    { tableName: 'coffee_dry_batches' }
  );

  CoffeeDryBatch.associate = (models) => {
    CoffeeDryBatch.belongsTo(models.CoffeeLot, { foreignKey: 'lotId', as: 'lot' });
    CoffeeDryBatch.belongsTo(models.User, { foreignKey: 'createdByUserId', as: 'createdBy' });
  };

  return CoffeeDryBatch;
};
