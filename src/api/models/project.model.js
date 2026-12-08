'use strict';

const { PROJECT_CATEGORIES, PROJECT_STATUSES, PROJECT_PRIORITIES } = require('../../constants/projects');

/** Proyecto o producto de Nexoon. */
module.exports = (sequelize, DataTypes) => {
  const Project = sequelize.define(
    'Project',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      code: { type: DataTypes.STRING(20), allowNull: false },
      name: { type: DataTypes.STRING(160), allowNull: false },
      description: { type: DataTypes.STRING(2000) },
      category: { type: DataTypes.ENUM(...PROJECT_CATEGORIES), allowNull: false },
      clientId: { type: DataTypes.UUID, field: 'client_id' },
      opportunityId: { type: DataTypes.UUID, field: 'opportunity_id' },
      status: { type: DataTypes.ENUM(...PROJECT_STATUSES), allowNull: false, defaultValue: 'idea' },
      priority: { type: DataTypes.ENUM(...PROJECT_PRIORITIES), allowNull: false, defaultValue: 'medium' },
      managerEmployeeId: { type: DataTypes.UUID, field: 'manager_employee_id' },
      startDate: { type: DataTypes.DATEONLY, field: 'start_date' },
      estimatedDeliveryDate: { type: DataTypes.DATEONLY, field: 'estimated_delivery_date' },
      actualDeliveryDate: { type: DataTypes.DATEONLY, field: 'actual_delivery_date' },
      technologies: { type: DataTypes.JSON },
      repositoryUrl: { type: DataTypes.STRING(300), field: 'repository_url' },
      productionUrl: { type: DataTypes.STRING(300), field: 'production_url' },
      // DECIMAL llega como string: nunca convertir a número de JavaScript.
      developmentPrice: { type: DataTypes.DECIMAL(18, 2), field: 'development_price' },
      currencyCode: { type: DataTypes.CHAR(3), allowNull: false, field: 'currency_code' },
      archivedAt: { type: DataTypes.DATE, field: 'archived_at' },
    },
    { tableName: 'projects' }
  );

  Project.associate = (models) => {
    Project.belongsTo(models.Client, { foreignKey: 'clientId', as: 'client' });
    Project.belongsTo(models.Opportunity, { foreignKey: 'opportunityId', as: 'opportunity' });
    Project.belongsTo(models.Employee, { foreignKey: 'managerEmployeeId', as: 'manager' });
    Project.hasMany(models.ProjectStatusHistory, { foreignKey: 'projectId', as: 'statusHistory' });
    Project.hasMany(models.ProjectMember, { foreignKey: 'projectId', as: 'members' });
    Project.hasMany(models.ProjectMilestone, { foreignKey: 'projectId', as: 'milestones' });
    Project.hasMany(models.ProjectVersion, { foreignKey: 'projectId', as: 'versions' });
  };

  return Project;
};
