'use strict';

const { BILLING_CYCLES, DOMAIN_STATUSES } = require('../../constants/infrastructure');

/** Dominio de Nexoon o de un cliente. Nunca guarda credenciales: solo dónde están. */
module.exports = (sequelize, DataTypes) => {
  const Domain = sequelize.define(
    'Domain',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      name: { type: DataTypes.STRING(253), allowNull: false },
      registrarVendorId: { type: DataTypes.UUID, field: 'registrar_vendor_id' },
      projectId: { type: DataTypes.UUID, field: 'project_id' },
      clientId: { type: DataTypes.UUID, field: 'client_id' },
      serverId: { type: DataTypes.UUID, field: 'server_id' },
      dnsProvider: { type: DataTypes.STRING(100), field: 'dns_provider' },
      registeredOn: { type: DataTypes.DATEONLY, field: 'registered_on' },
      expiresOn: { type: DataTypes.DATEONLY, field: 'expires_on' },
      autoRenew: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'auto_renew' },
      contractPrice: { type: DataTypes.DECIMAL(18, 2), field: 'contract_price' },
      currencyCode: { type: DataTypes.CHAR(3), field: 'currency_code' },
      billingCycle: { type: DataTypes.ENUM(...BILLING_CYCLES), field: 'billing_cycle' },
      status: { type: DataTypes.ENUM(...DOMAIN_STATUSES), allowNull: false, defaultValue: 'active' },
      endedOn: { type: DataTypes.DATEONLY, field: 'ended_on' },
      credentialsLocation: { type: DataTypes.STRING(255), field: 'credentials_location' },
      notes: { type: DataTypes.STRING(1000) },
      // Último chequeo del certificado (Fase 29).
      sslCheckedAt: { type: DataTypes.DATE(3), field: 'ssl_checked_at' },
      sslValidTo: { type: DataTypes.DATE(3), field: 'ssl_valid_to' },
      sslIssuer: { type: DataTypes.STRING(200), field: 'ssl_issuer' },
      sslTrusted: { type: DataTypes.BOOLEAN, field: 'ssl_trusted' },
      sslError: { type: DataTypes.STRING(300), field: 'ssl_error' },
    },
    { tableName: 'domains' }
  );

  Domain.associate = (models) => {
    Domain.belongsTo(models.Vendor, { foreignKey: 'registrarVendorId', as: 'registrar' });
    Domain.belongsTo(models.Project, { foreignKey: 'projectId', as: 'project' });
    Domain.belongsTo(models.Client, { foreignKey: 'clientId', as: 'client' });
    Domain.belongsTo(models.Server, { foreignKey: 'serverId', as: 'server' });
  };

  return Domain;
};
