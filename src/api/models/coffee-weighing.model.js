'use strict';

const { WEIGHING_SLOTS } = require('../../constants/coffee');

/**
 * Pesaje de NexCoffe (Fase 35): kilos de cereza de un recolector en un día
 * (mediodía, tarde…) y lote, con el precio por kilo con que se anotó.
 * `payrollId`: la planilla que lo pagó (mientras no esté pagado se corrige).
 */
module.exports = (sequelize, DataTypes) => {
  const CoffeeWeighing = sequelize.define(
    'CoffeeWeighing',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      pickerId: { type: DataTypes.UUID, allowNull: false, field: 'picker_id' },
      lotId: { type: DataTypes.UUID, field: 'lot_id' },
      weighDate: { type: DataTypes.DATEONLY, allowNull: false, field: 'weigh_date' },
      slot: { type: DataTypes.ENUM(...WEIGHING_SLOTS), allowNull: false, defaultValue: 'other' },
      kilos: { type: DataTypes.DECIMAL(10, 2), allowNull: false },
      pricePerKg: { type: DataTypes.DECIMAL(12, 2), allowNull: false, field: 'price_per_kg' },
      amount: { type: DataTypes.DECIMAL(18, 2), allowNull: false },
      payrollId: { type: DataTypes.UUID, field: 'payroll_id' },
      notes: { type: DataTypes.STRING(300) },
      createdByUserId: { type: DataTypes.UUID, field: 'created_by_user_id' },
    },
    { tableName: 'coffee_weighings' }
  );

  CoffeeWeighing.associate = (models) => {
    CoffeeWeighing.belongsTo(models.CoffeePicker, { foreignKey: 'pickerId', as: 'picker' });
    CoffeeWeighing.belongsTo(models.CoffeeLot, { foreignKey: 'lotId', as: 'lot' });
    CoffeeWeighing.belongsTo(models.CoffeePayroll, { foreignKey: 'payrollId', as: 'payroll' });
    CoffeeWeighing.belongsTo(models.User, { foreignKey: 'createdByUserId', as: 'createdBy' });
  };

  return CoffeeWeighing;
};
