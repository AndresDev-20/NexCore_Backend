'use strict';

const { ACTIVITY_TYPES } = require('../../constants/clients');

/** Actividad comercial: seguimiento programado o registro de algo que ya pasó. */
module.exports = (sequelize, DataTypes) => {
  const ClientActivity = sequelize.define(
    'ClientActivity',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      clientId: { type: DataTypes.UUID, allowNull: false, field: 'client_id' },
      opportunityId: { type: DataTypes.UUID, field: 'opportunity_id' },
      contactId: { type: DataTypes.UUID, field: 'contact_id' },
      type: { type: DataTypes.ENUM(...ACTIVITY_TYPES), allowNull: false },
      subject: { type: DataTypes.STRING(160), allowNull: false },
      details: { type: DataTypes.STRING(2000) },
      outcome: { type: DataTypes.STRING(1000) },
      scheduledAt: { type: DataTypes.DATE, field: 'scheduled_at' },
      completedAt: { type: DataTypes.DATE, field: 'completed_at' },
      assignedUserId: { type: DataTypes.UUID, field: 'assigned_user_id' },
      createdByUserId: { type: DataTypes.UUID, field: 'created_by_user_id' },
    },
    { tableName: 'client_activities' }
  );

  ClientActivity.associate = (models) => {
    ClientActivity.belongsTo(models.Client, { foreignKey: 'clientId', as: 'client' });
    ClientActivity.belongsTo(models.Opportunity, { foreignKey: 'opportunityId', as: 'opportunity' });
    ClientActivity.belongsTo(models.ClientContact, { foreignKey: 'contactId', as: 'contact' });
    ClientActivity.belongsTo(models.User, { foreignKey: 'assignedUserId', as: 'assignedTo' });
    ClientActivity.belongsTo(models.User, { foreignKey: 'createdByUserId', as: 'createdBy' });
  };

  return ClientActivity;
};
