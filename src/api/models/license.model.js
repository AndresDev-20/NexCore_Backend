'use strict';

const { LICENSE_STATUSES, LICENSE_STATUS_SOURCES, PLAN_CODES } = require('../../constants/products');

/** Licencia: plan + estado + vigencia de un tenant (contrato v1, sección 2). */
module.exports = (sequelize, DataTypes) => {
  const License = sequelize.define(
    'License',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      productId: { type: DataTypes.UUID, allowNull: false, field: 'product_id' },
      installationId: { type: DataTypes.UUID, allowNull: false, field: 'installation_id' },
      tenantId: { type: DataTypes.UUID, allowNull: false, field: 'tenant_id' },
      clientId: { type: DataTypes.UUID, allowNull: false, field: 'client_id' },
      planCode: { type: DataTypes.ENUM(...PLAN_CODES), allowNull: false, field: 'plan_code' },
      productPlanId: { type: DataTypes.UUID, field: 'product_plan_id' },
      contractId: { type: DataTypes.UUID, field: 'contract_id' },
      recurringServiceId: { type: DataTypes.UUID, field: 'recurring_service_id' },
      status: { type: DataTypes.ENUM(...LICENSE_STATUSES), allowNull: false },
      statusSource: { type: DataTypes.ENUM(...LICENSE_STATUS_SOURCES), allowNull: false, defaultValue: 'manual', field: 'status_source' },
      startsOn: { type: DataTypes.DATEONLY, allowNull: false, field: 'starts_on' },
      trialEndsOn: { type: DataTypes.DATEONLY, field: 'trial_ends_on' },
      graceUntil: { type: DataTypes.DATEONLY, field: 'grace_until' },
      suspendedReason: { type: DataTypes.STRING(500), field: 'suspended_reason' },
      cancelledOn: { type: DataTypes.DATEONLY, field: 'cancelled_on' },
      cancellationReason: { type: DataTypes.STRING(500), field: 'cancellation_reason' },
      notes: { type: DataTypes.STRING(1000) },
    },
    { tableName: 'licenses' }
  );

  License.associate = (models) => {
    License.belongsTo(models.Product, { foreignKey: 'productId', as: 'product' });
    License.belongsTo(models.ProductInstallation, { foreignKey: 'installationId', as: 'installation' });
    License.belongsTo(models.ProductTenant, { foreignKey: 'tenantId', as: 'tenant' });
    License.belongsTo(models.Client, { foreignKey: 'clientId', as: 'client' });
    License.belongsTo(models.ProductPlan, { foreignKey: 'productPlanId', as: 'price' });
    License.belongsTo(models.Contract, { foreignKey: 'contractId', as: 'contract' });
    License.belongsTo(models.RecurringService, { foreignKey: 'recurringServiceId', as: 'recurringService' });
    License.hasMany(models.LicenseEvent, { foreignKey: 'licenseId', as: 'events' });
  };

  return License;
};
