'use strict';

const { CLIENT_TYPES, CLIENT_TAX_ID_TYPES, CLIENT_STATUSES, CLIENT_SOURCES } = require('../../constants/clients');

/** Cliente o prospecto (status = 'prospect'). */
module.exports = (sequelize, DataTypes) => {
  const Client = sequelize.define(
    'Client',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      type: { type: DataTypes.ENUM(...CLIENT_TYPES), allowNull: false },
      name: { type: DataTypes.STRING(180), allowNull: false },
      tradeName: { type: DataTypes.STRING(120), field: 'trade_name' },
      taxIdType: { type: DataTypes.ENUM(...CLIENT_TAX_ID_TYPES), field: 'tax_id_type' },
      taxId: { type: DataTypes.STRING(40), field: 'tax_id' },
      taxIdDv: { type: DataTypes.CHAR(1), field: 'tax_id_dv' },
      countryCode: { type: DataTypes.CHAR(2), allowNull: false, defaultValue: 'CO', field: 'country_code' },
      city: { type: DataTypes.STRING(100) },
      address: { type: DataTypes.STRING(200) },
      email: { type: DataTypes.STRING(160) },
      phone: { type: DataTypes.STRING(30) },
      website: { type: DataTypes.STRING(200) },
      status: { type: DataTypes.ENUM(...CLIENT_STATUSES), allowNull: false, defaultValue: 'prospect' },
      source: { type: DataTypes.ENUM(...CLIENT_SOURCES) },
      ownerUserId: { type: DataTypes.UUID, field: 'owner_user_id' },
      becameClientAt: { type: DataTypes.DATEONLY, field: 'became_client_at' },
      archivedAt: { type: DataTypes.DATE, field: 'archived_at' },
      notes: { type: DataTypes.STRING(1000) },
    },
    { tableName: 'clients' }
  );

  Client.associate = (models) => {
    Client.belongsTo(models.User, { foreignKey: 'ownerUserId', as: 'owner' });
    Client.hasMany(models.ClientContact, { foreignKey: 'clientId', as: 'contacts' });
    Client.hasMany(models.Opportunity, { foreignKey: 'clientId', as: 'opportunities' });
    // Contacto principal: se incluye SIEMPRE con `where: { isPrimary: true }`
    // (ver client.service). No se usa `scope` porque Sequelize no traduce ahí
    // el nombre del atributo a la columna (is_primary).
    Client.hasOne(models.ClientContact, { foreignKey: 'clientId', as: 'primaryContact' });
  };

  return Client;
};
