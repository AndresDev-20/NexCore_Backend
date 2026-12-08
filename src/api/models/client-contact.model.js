'use strict';

/**
 * Contacto de un cliente. `primary_client_id` es una columna generada por la
 * base (garantiza un solo principal por cliente): no se declara aquí para que
 * Sequelize nunca intente escribirla.
 */
module.exports = (sequelize, DataTypes) => {
  const ClientContact = sequelize.define(
    'ClientContact',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      clientId: { type: DataTypes.UUID, allowNull: false, field: 'client_id' },
      fullName: { type: DataTypes.STRING(120), allowNull: false, field: 'full_name' },
      jobTitle: { type: DataTypes.STRING(100), field: 'job_title' },
      email: { type: DataTypes.STRING(160) },
      phone: { type: DataTypes.STRING(30) },
      isPrimary: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'is_primary' },
      notes: { type: DataTypes.STRING(500) },
      // Con milisegundos: define cuál es "el contacto más antiguo" al promover un principal.
      createdAt: { type: DataTypes.DATE(3), field: 'created_at' },
    },
    { tableName: 'client_contacts' }
  );

  ClientContact.associate = (models) => {
    ClientContact.belongsTo(models.Client, { foreignKey: 'clientId', as: 'client' });
  };

  return ClientContact;
};
