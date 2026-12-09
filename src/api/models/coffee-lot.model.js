'use strict';

const { LOT_STATUSES } = require('../../constants/coffee');

/** Lote de café de NexCoffe (Fase 34). La edad y la etapa se calculan. */
module.exports = (sequelize, DataTypes) => {
  const CoffeeLot = sequelize.define(
    'CoffeeLot',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      code: { type: DataTypes.STRING(20), allowNull: false },
      name: { type: DataTypes.STRING(120), allowNull: false },
      location: { type: DataTypes.STRING(200) },
      areaHectares: { type: DataTypes.DECIMAL(10, 4), field: 'area_hectares' },
      variety: { type: DataTypes.STRING(80), allowNull: false },
      trees: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      plantedOn: { type: DataTypes.DATEONLY, allowNull: false, field: 'planted_on' },
      firstHarvestMonths: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false, defaultValue: 24, field: 'first_harvest_months' },
      status: { type: DataTypes.ENUM(...LOT_STATUSES), allowNull: false, defaultValue: 'active' },
      notes: { type: DataTypes.STRING(1000) },
      createdByUserId: { type: DataTypes.UUID, field: 'created_by_user_id' },
    },
    { tableName: 'coffee_lots' }
  );

  CoffeeLot.associate = (models) => {
    CoffeeLot.hasMany(models.CoffeeInvestment, { foreignKey: 'lotId', as: 'investments' });
    CoffeeLot.hasMany(models.CoffeeCarePlan, { foreignKey: 'lotId', as: 'carePlans' });
    CoffeeLot.belongsTo(models.User, { foreignKey: 'createdByUserId', as: 'createdBy' });
  };

  return CoffeeLot;
};
