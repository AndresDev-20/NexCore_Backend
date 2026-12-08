'use strict';

const { BILLING_CYCLES, SERVICE_STATUSES, SERVICE_TYPES } = require('../../constants/infrastructure');

/** Servicio de infraestructura (SSL, base de datos, backups, API, SaaS…). Nunca guarda credenciales. */
module.exports = (sequelize, DataTypes) => {
  const InfrastructureService = sequelize.define(
    'InfrastructureService',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      name: { type: DataTypes.STRING(120), allowNull: false },
      type: { type: DataTypes.ENUM(...SERVICE_TYPES), allowNull: false },
      vendorId: { type: DataTypes.UUID, field: 'vendor_id' },
      serverId: { type: DataTypes.UUID, field: 'server_id' },
      domainId: { type: DataTypes.UUID, field: 'domain_id' },
      projectId: { type: DataTypes.UUID, field: 'project_id' },
      planName: { type: DataTypes.STRING(100), field: 'plan_name' },
      startedOn: { type: DataTypes.DATEONLY, field: 'started_on' },
      renewsOn: { type: DataTypes.DATEONLY, field: 'renews_on' },
      autoRenew: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'auto_renew' },
      contractPrice: { type: DataTypes.DECIMAL(18, 2), field: 'contract_price' },
      currencyCode: { type: DataTypes.CHAR(3), field: 'currency_code' },
      billingCycle: { type: DataTypes.ENUM(...BILLING_CYCLES), field: 'billing_cycle' },
      status: { type: DataTypes.ENUM(...SERVICE_STATUSES), allowNull: false, defaultValue: 'active' },
      cancelledOn: { type: DataTypes.DATEONLY, field: 'cancelled_on' },
      credentialsLocation: { type: DataTypes.STRING(255), field: 'credentials_location' },
      notes: { type: DataTypes.STRING(1000) },
    },
    { tableName: 'infrastructure_services' }
  );

  InfrastructureService.associate = (models) => {
    InfrastructureService.belongsTo(models.Vendor, { foreignKey: 'vendorId', as: 'vendor' });
    InfrastructureService.belongsTo(models.Server, { foreignKey: 'serverId', as: 'server' });
    InfrastructureService.belongsTo(models.Domain, { foreignKey: 'domainId', as: 'domain' });
    InfrastructureService.belongsTo(models.Project, { foreignKey: 'projectId', as: 'project' });
  };

  return InfrastructureService;
};
