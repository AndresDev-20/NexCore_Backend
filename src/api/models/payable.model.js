'use strict';

const { DOCUMENT_STATUSES } = require('../../constants/finance');

/** Cuenta por pagar: lo que Nexoon le debe a un proveedor (con proyecto: costo del proyecto). Importes DECIMAL como texto. */
module.exports = (sequelize, DataTypes) => {
  const Payable = sequelize.define(
    'Payable',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      code: { type: DataTypes.STRING(20) },
      vendorId: { type: DataTypes.UUID, allowNull: false, field: 'vendor_id' },
      projectId: { type: DataTypes.UUID, field: 'project_id' },
      /** Costo compartido de un servidor (excluyente con projectId): se prorratea entre proyectos. */
      serverId: { type: DataTypes.UUID, field: 'server_id' },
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
    { tableName: 'payables' }
  );

  Payable.associate = (models) => {
    Payable.belongsTo(models.Vendor, { foreignKey: 'vendorId', as: 'vendor' });
    Payable.belongsTo(models.Project, { foreignKey: 'projectId', as: 'project' });
    Payable.belongsTo(models.Server, { foreignKey: 'serverId', as: 'server' });
    Payable.belongsTo(models.Category, { foreignKey: 'categoryId', as: 'category' });
    Payable.belongsTo(models.User, { foreignKey: 'issuedByUserId', as: 'issuedBy' });
    Payable.belongsTo(models.User, { foreignKey: 'voidedByUserId', as: 'voidedBy' });
  };

  return Payable;
};
