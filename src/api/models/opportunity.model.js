'use strict';

const { OPPORTUNITY_STAGES } = require('../../constants/clients');

/** Oportunidad comercial (un negocio en el embudo de ventas). */
module.exports = (sequelize, DataTypes) => {
  const Opportunity = sequelize.define(
    'Opportunity',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      clientId: { type: DataTypes.UUID, allowNull: false, field: 'client_id' },
      title: { type: DataTypes.STRING(160), allowNull: false },
      description: { type: DataTypes.STRING(1000) },
      stage: { type: DataTypes.ENUM(...OPPORTUNITY_STAGES), allowNull: false, defaultValue: 'new' },
      // DECIMAL llega como string: nunca convertir a número de JavaScript.
      estimatedAmount: { type: DataTypes.DECIMAL(18, 2), field: 'estimated_amount' },
      currencyCode: { type: DataTypes.CHAR(3), allowNull: false, field: 'currency_code' },
      probability: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false },
      expectedCloseDate: { type: DataTypes.DATEONLY, field: 'expected_close_date' },
      closedAt: { type: DataTypes.DATEONLY, field: 'closed_at' },
      lostReason: { type: DataTypes.STRING(500), field: 'lost_reason' },
      ownerUserId: { type: DataTypes.UUID, field: 'owner_user_id' },
    },
    { tableName: 'opportunities' }
  );

  Opportunity.associate = (models) => {
    Opportunity.belongsTo(models.Client, { foreignKey: 'clientId', as: 'client' });
    Opportunity.belongsTo(models.User, { foreignKey: 'ownerUserId', as: 'owner' });
  };

  return Opportunity;
};
