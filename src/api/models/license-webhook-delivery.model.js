'use strict';

/** Aviso a un producto de que cambió una licencia (bandeja de salida de webhooks, Fase 23). */
module.exports = (sequelize, DataTypes) => {
  const LicenseWebhookDelivery = sequelize.define(
    'LicenseWebhookDelivery',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      installationId: { type: DataTypes.UUID, allowNull: false, field: 'installation_id' },
      licenseId: { type: DataTypes.UUID, field: 'license_id' },
      tenantRef: { type: DataTypes.STRING(100), allowNull: false, field: 'tenant_ref' },
      event: { type: DataTypes.STRING(40), allowNull: false },
      status: { type: DataTypes.ENUM('pending', 'delivered', 'failed'), allowNull: false, defaultValue: 'pending' },
      attempts: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false, defaultValue: 0 },
      nextAttemptAt: { type: DataTypes.DATE(3), field: 'next_attempt_at' },
      lastAttemptAt: { type: DataTypes.DATE(3), field: 'last_attempt_at' },
      lastStatusCode: { type: DataTypes.SMALLINT.UNSIGNED, field: 'last_status_code' },
      lastError: { type: DataTypes.STRING(300), field: 'last_error' },
      deliveredAt: { type: DataTypes.DATE(3), field: 'delivered_at' },
      createdAt: { type: DataTypes.DATE(3), field: 'created_at' },
      updatedAt: { type: DataTypes.DATE(3), field: 'updated_at' },
    },
    { tableName: 'license_webhook_deliveries' }
  );

  LicenseWebhookDelivery.associate = (models) => {
    LicenseWebhookDelivery.belongsTo(models.ProductInstallation, { foreignKey: 'installationId', as: 'installation' });
    LicenseWebhookDelivery.belongsTo(models.License, { foreignKey: 'licenseId', as: 'license' });
  };

  return LicenseWebhookDelivery;
};
