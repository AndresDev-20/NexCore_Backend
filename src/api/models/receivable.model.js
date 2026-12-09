'use strict';

const { DOCUMENT_STATUSES } = require('../../constants/finance');

/** Cuenta por cobrar: lo que un cliente le debe a Nexoon. Importes DECIMAL como texto. */
module.exports = (sequelize, DataTypes) => {
  const Receivable = sequelize.define(
    'Receivable',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      code: { type: DataTypes.STRING(20) },
      clientId: { type: DataTypes.UUID, allowNull: false, field: 'client_id' },
      projectId: { type: DataTypes.UUID, field: 'project_id' },
      /** Cuota de una venta de proyecto (Fase 32). */
      projectSaleId: { type: DataTypes.UUID, field: 'project_sale_id' },
      /** Cobro generado por un servicio recurrente (17.3) y el período que cubre. */
      recurringServiceId: { type: DataTypes.UUID, field: 'recurring_service_id' },
      periodStart: { type: DataTypes.DATEONLY, field: 'period_start' },
      periodEnd: { type: DataTypes.DATEONLY, field: 'period_end' },
      categoryId: { type: DataTypes.UUID, allowNull: false, field: 'category_id' },
      concept: { type: DataTypes.STRING(200), allowNull: false },
      notes: { type: DataTypes.STRING(1000) },
      externalInvoiceNumber: { type: DataTypes.STRING(60), field: 'external_invoice_number' },
      issueDate: { type: DataTypes.DATEONLY, allowNull: false, field: 'issue_date' },
      dueDate: { type: DataTypes.DATEONLY, allowNull: false, field: 'due_date' },
      currencyCode: { type: DataTypes.CHAR(3), allowNull: false, field: 'currency_code' },
      subtotal: { type: DataTypes.DECIMAL(18, 2), allowNull: false },
      taxAmount: { type: DataTypes.DECIMAL(18, 2), allowNull: false, defaultValue: '0', field: 'tax_amount' },
      total: { type: DataTypes.DECIMAL(18, 2), allowNull: false },
      amountPaid: { type: DataTypes.DECIMAL(18, 2), allowNull: false, defaultValue: '0', field: 'amount_paid' },
      exchangeRate: { type: DataTypes.DECIMAL(18, 6), field: 'exchange_rate' },
      totalBase: { type: DataTypes.DECIMAL(18, 2), field: 'total_base' },
      status: { type: DataTypes.ENUM(...DOCUMENT_STATUSES), allowNull: false, defaultValue: 'draft' },
      issuedAt: { type: DataTypes.DATE, field: 'issued_at' },
      issuedByUserId: { type: DataTypes.UUID, field: 'issued_by_user_id' },
      voidedAt: { type: DataTypes.DATE, field: 'voided_at' },
      voidedByUserId: { type: DataTypes.UUID, field: 'voided_by_user_id' },
      voidReason: { type: DataTypes.STRING(500), field: 'void_reason' },
    },
    { tableName: 'receivables' }
  );

  Receivable.associate = (models) => {
    Receivable.belongsTo(models.Client, { foreignKey: 'clientId', as: 'client' });
    Receivable.belongsTo(models.Project, { foreignKey: 'projectId', as: 'project' });
    Receivable.belongsTo(models.ProjectSale, { foreignKey: 'projectSaleId', as: 'projectSale' });
    Receivable.belongsTo(models.RecurringService, { foreignKey: 'recurringServiceId', as: 'recurringService' });
    Receivable.belongsTo(models.Category, { foreignKey: 'categoryId', as: 'category' });
    Receivable.belongsTo(models.User, { foreignKey: 'issuedByUserId', as: 'issuedBy' });
    Receivable.belongsTo(models.User, { foreignKey: 'voidedByUserId', as: 'voidedBy' });
  };

  return Receivable;
};
