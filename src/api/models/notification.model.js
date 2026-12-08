'use strict';

/** Notificación interna para un usuario (Fase 21). */
module.exports = (sequelize, DataTypes) => {
  const Notification = sequelize.define(
    'Notification',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      userId: { type: DataTypes.UUID, allowNull: false, field: 'user_id' },
      type: { type: DataTypes.STRING(40), allowNull: false },
      title: { type: DataTypes.STRING(200), allowNull: false },
      body: { type: DataTypes.STRING(500) },
      linkType: { type: DataTypes.STRING(30), field: 'link_type' },
      linkId: { type: DataTypes.UUID, field: 'link_id' },
      dedupeKey: { type: DataTypes.STRING(150), field: 'dedupe_key' },
      actorUserId: { type: DataTypes.UUID, field: 'actor_user_id' },
      readAt: { type: DataTypes.DATE, field: 'read_at' },
      // Con milisegundos: la bandeja conserva el orden en que llegaron.
      createdAt: { type: DataTypes.DATE(3), field: 'created_at' },
      updatedAt: { type: DataTypes.DATE(3), field: 'updated_at' },
    },
    { tableName: 'notifications' }
  );

  Notification.associate = (models) => {
    Notification.belongsTo(models.User, { foreignKey: 'userId', as: 'user' });
    Notification.belongsTo(models.User, { foreignKey: 'actorUserId', as: 'actor' });
  };

  return Notification;
};
