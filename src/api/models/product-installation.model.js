'use strict';

const { INSTALLATION_ENVIRONMENTS, INSTALLATION_STATUSES, INSTALLATION_TENANCIES } = require('../../constants/products');

/**
 * Instalación (despliegue) de un producto. Su id es el NEXCORE_INSTALLATION_ID.
 * El secreto nunca se guarda en claro: hash (autenticar) + cifrado (webhooks).
 * Los campos del secreto no se serializan nunca hacia la API.
 */
module.exports = (sequelize, DataTypes) => {
  const ProductInstallation = sequelize.define(
    'ProductInstallation',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      productId: { type: DataTypes.UUID, allowNull: false, field: 'product_id' },
      name: { type: DataTypes.STRING(120), allowNull: false },
      baseUrl: { type: DataTypes.STRING(300), allowNull: false, field: 'base_url' },
      tenancy: { type: DataTypes.ENUM(...INSTALLATION_TENANCIES), allowNull: false },
      environment: { type: DataTypes.ENUM(...INSTALLATION_ENVIRONMENTS), allowNull: false },
      serverId: { type: DataTypes.UUID, field: 'server_id' },
      clientId: { type: DataTypes.UUID, field: 'client_id' },
      status: { type: DataTypes.ENUM(...INSTALLATION_STATUSES), allowNull: false, defaultValue: 'active' },
      secretHash: { type: DataTypes.CHAR(64), allowNull: false, field: 'secret_hash' },
      secretCiphertext: { type: DataTypes.STRING(200), allowNull: false, field: 'secret_ciphertext' },
      secretHint: { type: DataTypes.CHAR(4), allowNull: false, field: 'secret_hint' },
      secretRotatedAt: { type: DataTypes.DATE(3), allowNull: false, field: 'secret_rotated_at' },
      manifestId: { type: DataTypes.UUID, field: 'manifest_id' },
      lastSeenAt: { type: DataTypes.DATE(3), field: 'last_seen_at' },
      lastHeartbeatAt: { type: DataTypes.DATE(3), field: 'last_heartbeat_at' },
      reportedVersion: { type: DataTypes.STRING(40), field: 'reported_version' },
      reportedEnvironment: { type: DataTypes.ENUM(...INSTALLATION_ENVIRONMENTS), field: 'reported_environment' },
      startedAt: { type: DataTypes.DATE(3), field: 'started_at' },
      revokedAt: { type: DataTypes.DATE(3), field: 'revoked_at' },
      revokedReason: { type: DataTypes.STRING(500), field: 'revoked_reason' },
      notes: { type: DataTypes.STRING(1000) },
    },
    { tableName: 'product_installations' }
  );

  ProductInstallation.associate = (models) => {
    ProductInstallation.belongsTo(models.Product, { foreignKey: 'productId', as: 'product' });
    ProductInstallation.belongsTo(models.Server, { foreignKey: 'serverId', as: 'server' });
    ProductInstallation.belongsTo(models.Client, { foreignKey: 'clientId', as: 'client' });
    ProductInstallation.belongsTo(models.ProductManifest, { foreignKey: 'manifestId', as: 'manifest' });
    ProductInstallation.hasMany(models.ProductTenant, { foreignKey: 'installationId', as: 'tenants' });
  };

  return ProductInstallation;
};
