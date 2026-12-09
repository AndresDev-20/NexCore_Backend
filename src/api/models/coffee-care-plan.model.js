'use strict';

const { ACTIVITY_TYPES, INTERVAL_UNITS } = require('../../constants/coffee');

/** Plan de labores de NexCoffe (Fase 34): cada cuánto toca una labor, por lote o para toda la finca. */
module.exports = (sequelize, DataTypes) => {
  const CoffeeCarePlan = sequelize.define(
    'CoffeeCarePlan',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      lotId: { type: DataTypes.UUID, field: 'lot_id' },
      activityType: { type: DataTypes.ENUM(...ACTIVITY_TYPES), allowNull: false, field: 'activity_type' },
      intervalValue: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: false, field: 'interval_value' },
      intervalUnit: { type: DataTypes.ENUM(...INTERVAL_UNITS), allowNull: false, field: 'interval_unit' },
      startOn: { type: DataTypes.DATEONLY, allowNull: false, field: 'start_on' },
      notes: { type: DataTypes.STRING(500) },
      isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true, field: 'is_active' },
      createdByUserId: { type: DataTypes.UUID, field: 'created_by_user_id' },
    },
    { tableName: 'coffee_care_plans' }
  );

  CoffeeCarePlan.associate = (models) => {
    CoffeeCarePlan.belongsTo(models.CoffeeLot, { foreignKey: 'lotId', as: 'lot' });
    CoffeeCarePlan.belongsTo(models.User, { foreignKey: 'createdByUserId', as: 'createdBy' });
  };

  return CoffeeCarePlan;
};
