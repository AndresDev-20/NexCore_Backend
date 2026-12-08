'use strict';

const { BILLING_CYCLES, SERVER_KINDS, SERVER_STATUSES } = require('../../constants/infrastructure');

/** Servidor de Nexoon. Nunca guarda credenciales: solo dónde están. Importes DECIMAL como texto. */
module.exports = (sequelize, DataTypes) => {
  const Server = sequelize.define(
    'Server',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      name: { type: DataTypes.STRING(100), allowNull: false },
      vendorId: { type: DataTypes.UUID, field: 'vendor_id' },
      kind: { type: DataTypes.ENUM(...SERVER_KINDS), allowNull: false },
      status: { type: DataTypes.ENUM(...SERVER_STATUSES), allowNull: false, defaultValue: 'active' },
      ipAddress: { type: DataTypes.STRING(45), field: 'ip_address' },
      hostname: { type: DataTypes.STRING(253) },
      operatingSystem: { type: DataTypes.STRING(100), field: 'operating_system' },
      region: { type: DataTypes.STRING(100) },
      planName: { type: DataTypes.STRING(100), field: 'plan_name' },
      cpuCores: { type: DataTypes.SMALLINT.UNSIGNED, field: 'cpu_cores' },
      ramGb: { type: DataTypes.DECIMAL(8, 2), field: 'ram_gb' },
      storageGb: { type: DataTypes.DECIMAL(10, 2), field: 'storage_gb' },
      bandwidthTb: { type: DataTypes.DECIMAL(8, 2), field: 'bandwidth_tb' },
      contractPrice: { type: DataTypes.DECIMAL(18, 2), field: 'contract_price' },
      currencyCode: { type: DataTypes.CHAR(3), field: 'currency_code' },
      billingCycle: { type: DataTypes.ENUM(...BILLING_CYCLES), field: 'billing_cycle' },
      contractedOn: { type: DataTypes.DATEONLY, field: 'contracted_on' },
      renewsOn: { type: DataTypes.DATEONLY, field: 'renews_on' },
      autoRenew: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'auto_renew' },
      credentialsLocation: { type: DataTypes.STRING(255), field: 'credentials_location' },
      notes: { type: DataTypes.STRING(1000) },
      cancelledOn: { type: DataTypes.DATEONLY, field: 'cancelled_on' },
    },
    { tableName: 'servers' }
  );

  Server.associate = (models) => {
    Server.belongsTo(models.Vendor, { foreignKey: 'vendorId', as: 'vendor' });
    Server.hasMany(models.ServerProject, { foreignKey: 'serverId', as: 'allocations' });
  };

  return Server;
};
