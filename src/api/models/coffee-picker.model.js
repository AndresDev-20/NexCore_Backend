'use strict';

/** Recolector de NexCoffe (Fase 35): lista propia, no es colaborador de Nexoon ni usuario. */
module.exports = (sequelize, DataTypes) => {
  const CoffeePicker = sequelize.define(
    'CoffeePicker',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      name: { type: DataTypes.STRING(120), allowNull: false },
      documentNumber: { type: DataTypes.STRING(30), field: 'document_number' },
      phone: { type: DataTypes.STRING(30) },
      isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true, field: 'is_active' },
      notes: { type: DataTypes.STRING(500) },
      createdByUserId: { type: DataTypes.UUID, field: 'created_by_user_id' },
    },
    { tableName: 'coffee_pickers' }
  );

  CoffeePicker.associate = (models) => {
    CoffeePicker.hasMany(models.CoffeeWeighing, { foreignKey: 'pickerId', as: 'weighings' });
  };

  return CoffeePicker;
};
