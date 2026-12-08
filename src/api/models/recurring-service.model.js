'use strict';

const { RECURRING_SERVICE_STATUSES, SERVICE_BILLING_CYCLES } = require('../../constants/contracts');

/** Servicio recurrente de un contrato: lo que se cobra cada período. Importes DECIMAL como texto. */
module.exports = (sequelize, DataTypes) => {
  const RecurringService = sequelize.define(
    'RecurringService',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      contractId: { type: DataTypes.UUID, allowNull: false, field: 'contract_id' },
      // Licencia que cobra este servicio (Fase 23); NULL en los servicios normales.
      licenseId: { type: DataTypes.UUID, field: 'license_id' },
      name: { type: DataTypes.STRING(150), allowNull: false },
      description: { type: DataTypes.STRING(500) },
      categoryId: { type: DataTypes.UUID, allowNull: false, field: 'category_id' },
      subtotal: { type: DataTypes.DECIMAL(18, 2), allowNull: false },
      taxAmount: { type: DataTypes.DECIMAL(18, 2), allowNull: false, defaultValue: '0', field: 'tax_amount' },
      currencyCode: { type: DataTypes.CHAR(3), allowNull: false, field: 'currency_code' },
      billingCycle: { type: DataTypes.ENUM(...SERVICE_BILLING_CYCLES), allowNull: false, field: 'billing_cycle' },
      startDate: { type: DataTypes.DATEONLY, allowNull: false, field: 'start_date' },
      endDate: { type: DataTypes.DATEONLY, field: 'end_date' },
      nextPeriodIndex: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0, field: 'next_period_index' },
      nextBillingDate: { type: DataTypes.DATEONLY, field: 'next_billing_date' },
      status: { type: DataTypes.ENUM(...RECURRING_SERVICE_STATUSES), allowNull: false, defaultValue: 'active' },
      pausedOn: { type: DataTypes.DATEONLY, field: 'paused_on' },
      endedOn: { type: DataTypes.DATEONLY, field: 'ended_on' },
      notes: { type: DataTypes.STRING(1000) },
    },
    { tableName: 'recurring_services' }
  );

  RecurringService.associate = (models) => {
    RecurringService.belongsTo(models.Contract, { foreignKey: 'contractId', as: 'contract' });
    RecurringService.belongsTo(models.Category, { foreignKey: 'categoryId', as: 'category' });
  };

  return RecurringService;
};
