'use strict';

const { SALE_STATUSES } = require('../../constants/projects');

/**
 * Venta de un proyecto a un cliente (Fase 32): precio de lista copiado del
 * proyecto, precio acordado (0 = regalo), fechas de entrega y plan de pagos
 * (las cuotas son cuentas por cobrar con project_sale_id). Importes DECIMAL
 * como texto.
 */
module.exports = (sequelize, DataTypes) => {
  const ProjectSale = sequelize.define(
    'ProjectSale',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      code: { type: DataTypes.STRING(20), allowNull: false },
      projectId: { type: DataTypes.UUID, allowNull: false, field: 'project_id' },
      clientId: { type: DataTypes.UUID, allowNull: false, field: 'client_id' },
      opportunityId: { type: DataTypes.UUID, field: 'opportunity_id' },
      contractId: { type: DataTypes.UUID, field: 'contract_id' },
      categoryId: { type: DataTypes.UUID, field: 'category_id' },
      saleDate: { type: DataTypes.DATEONLY, allowNull: false, field: 'sale_date' },
      currencyCode: { type: DataTypes.CHAR(3), allowNull: false, field: 'currency_code' },
      listPrice: { type: DataTypes.DECIMAL(18, 2), field: 'list_price' },
      listCurrencyCode: { type: DataTypes.CHAR(3), field: 'list_currency_code' },
      agreedPrice: { type: DataTypes.DECIMAL(18, 2), allowNull: false, field: 'agreed_price' },
      startDate: { type: DataTypes.DATEONLY, field: 'start_date' },
      estimatedDeliveryDate: { type: DataTypes.DATEONLY, field: 'estimated_delivery_date' },
      actualDeliveryDate: { type: DataTypes.DATEONLY, field: 'actual_delivery_date' },
      status: { type: DataTypes.ENUM(...SALE_STATUSES), allowNull: false, defaultValue: 'in_progress' },
      notes: { type: DataTypes.STRING(1000) },
      createdByUserId: { type: DataTypes.UUID, field: 'created_by_user_id' },
      cancelledAt: { type: DataTypes.DATE, field: 'cancelled_at' },
      cancelledByUserId: { type: DataTypes.UUID, field: 'cancelled_by_user_id' },
      cancelReason: { type: DataTypes.STRING(500), field: 'cancel_reason' },
    },
    { tableName: 'project_sales' }
  );

  ProjectSale.associate = (models) => {
    ProjectSale.belongsTo(models.Project, { foreignKey: 'projectId', as: 'project' });
    ProjectSale.belongsTo(models.Client, { foreignKey: 'clientId', as: 'client' });
    ProjectSale.belongsTo(models.Opportunity, { foreignKey: 'opportunityId', as: 'opportunity' });
    ProjectSale.belongsTo(models.Contract, { foreignKey: 'contractId', as: 'contract' });
    ProjectSale.belongsTo(models.Category, { foreignKey: 'categoryId', as: 'category' });
    ProjectSale.belongsTo(models.User, { foreignKey: 'createdByUserId', as: 'createdBy' });
    ProjectSale.belongsTo(models.User, { foreignKey: 'cancelledByUserId', as: 'cancelledBy' });
    ProjectSale.hasMany(models.Receivable, { foreignKey: 'projectSaleId', as: 'installments' });
  };

  return ProjectSale;
};
