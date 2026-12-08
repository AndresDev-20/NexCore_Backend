'use strict';

const { CONTRACT_STATUSES, CONTRACT_TYPES } = require('../../constants/contracts');

/** Contrato con un cliente. Importes DECIMAL como texto. */
module.exports = (sequelize, DataTypes) => {
  const Contract = sequelize.define(
    'Contract',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      code: { type: DataTypes.STRING(20), allowNull: false },
      clientId: { type: DataTypes.UUID, allowNull: false, field: 'client_id' },
      projectId: { type: DataTypes.UUID, field: 'project_id' },
      ownerUserId: { type: DataTypes.UUID, field: 'owner_user_id' },
      title: { type: DataTypes.STRING(200), allowNull: false },
      type: { type: DataTypes.ENUM(...CONTRACT_TYPES), allowNull: false },
      status: { type: DataTypes.ENUM(...CONTRACT_STATUSES), allowNull: false, defaultValue: 'draft' },
      signedOn: { type: DataTypes.DATEONLY, field: 'signed_on' },
      startDate: { type: DataTypes.DATEONLY, field: 'start_date' },
      endDate: { type: DataTypes.DATEONLY, field: 'end_date' },
      autoRenew: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'auto_renew' },
      renewalMonths: { type: DataTypes.SMALLINT.UNSIGNED, field: 'renewal_months' },
      noticeDays: { type: DataTypes.SMALLINT.UNSIGNED, field: 'notice_days' },
      contractValue: { type: DataTypes.DECIMAL(18, 2), field: 'contract_value' },
      currencyCode: { type: DataTypes.CHAR(3), field: 'currency_code' },
      terms: { type: DataTypes.TEXT },
      notes: { type: DataTypes.STRING(1000) },
      endedOn: { type: DataTypes.DATEONLY, field: 'ended_on' },
      cancelledOn: { type: DataTypes.DATEONLY, field: 'cancelled_on' },
      cancellationReason: { type: DataTypes.STRING(500), field: 'cancellation_reason' },
    },
    { tableName: 'contracts' }
  );

  Contract.associate = (models) => {
    Contract.belongsTo(models.Client, { foreignKey: 'clientId', as: 'client' });
    Contract.belongsTo(models.Project, { foreignKey: 'projectId', as: 'project' });
    Contract.belongsTo(models.User, { foreignKey: 'ownerUserId', as: 'owner' });
    Contract.hasMany(models.RecurringService, { foreignKey: 'contractId', as: 'services' });
  };

  return Contract;
};
