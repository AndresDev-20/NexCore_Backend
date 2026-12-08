'use strict';

/** Cuenta de un cliente dentro de una instalación (`default` en single-tenant). */
module.exports = (sequelize, DataTypes) => {
  const ProductTenant = sequelize.define(
    'ProductTenant',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      installationId: { type: DataTypes.UUID, allowNull: false, field: 'installation_id' },
      tenantRef: { type: DataTypes.STRING(100), allowNull: false, field: 'tenant_ref' },
      clientId: { type: DataTypes.UUID, field: 'client_id' },
      firstSeenAt: { type: DataTypes.DATE(3), field: 'first_seen_at' },
      lastSeenAt: { type: DataTypes.DATE(3), field: 'last_seen_at' },
      usage: { type: DataTypes.JSON },
      usageReportedAt: { type: DataTypes.DATE(3), field: 'usage_reported_at' },
    },
    { tableName: 'product_tenants' }
  );

  ProductTenant.associate = (models) => {
    ProductTenant.belongsTo(models.ProductInstallation, { foreignKey: 'installationId', as: 'installation' });
    ProductTenant.belongsTo(models.Client, { foreignKey: 'clientId', as: 'client' });
  };

  return ProductTenant;
};
