'use strict';

/** Correo de un aviso (bandeja de salida con reintentos, Fase 29). */
module.exports = (sequelize, DataTypes) => {
  const EmailDelivery = sequelize.define(
    'EmailDelivery',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      userId: { type: DataTypes.UUID, allowNull: false, field: 'user_id' },
      notificationType: { type: DataTypes.STRING(40), allowNull: false, field: 'notification_type' },
      toEmail: { type: DataTypes.STRING(190), allowNull: false, field: 'to_email' },
      subject: { type: DataTypes.STRING(200), allowNull: false },
      bodyText: { type: DataTypes.TEXT, allowNull: false, field: 'body_text' },
      linkUrl: { type: DataTypes.STRING(500), field: 'link_url' },
      dedupeKey: { type: DataTypes.STRING(150), field: 'dedupe_key' },
      status: { type: DataTypes.ENUM('pending', 'sent', 'failed'), allowNull: false, defaultValue: 'pending' },
      attempts: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false, defaultValue: 0 },
      nextAttemptAt: { type: DataTypes.DATE(3), field: 'next_attempt_at' },
      lastAttemptAt: { type: DataTypes.DATE(3), field: 'last_attempt_at' },
      lastError: { type: DataTypes.STRING(300), field: 'last_error' },
      messageId: { type: DataTypes.STRING(250), field: 'message_id' },
      sentAt: { type: DataTypes.DATE(3), field: 'sent_at' },
      createdAt: { type: DataTypes.DATE(3), field: 'created_at' },
      updatedAt: { type: DataTypes.DATE(3), field: 'updated_at' },
    },
    { tableName: 'email_deliveries' }
  );

  EmailDelivery.associate = (models) => {
    EmailDelivery.belongsTo(models.User, { foreignKey: 'userId', as: 'user' });
  };

  return EmailDelivery;
};
