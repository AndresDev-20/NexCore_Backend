'use strict';

/** Preferencia de un usuario para un tipo de aviso (Fase 29). Sin fila: valores por defecto. */
module.exports = (sequelize, DataTypes) => {
  const NotificationPreference = sequelize.define(
    'NotificationPreference',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      userId: { type: DataTypes.UUID, allowNull: false, field: 'user_id' },
      type: { type: DataTypes.STRING(40), allowNull: false },
      inApp: { type: DataTypes.BOOLEAN, allowNull: false, field: 'in_app' },
      email: { type: DataTypes.BOOLEAN, allowNull: false },
      createdAt: { type: DataTypes.DATE(3), field: 'created_at' },
      updatedAt: { type: DataTypes.DATE(3), field: 'updated_at' },
    },
    { tableName: 'notification_preferences' }
  );

  NotificationPreference.associate = (models) => {
    NotificationPreference.belongsTo(models.User, { foreignKey: 'userId', as: 'user' });
  };

  return NotificationPreference;
};
