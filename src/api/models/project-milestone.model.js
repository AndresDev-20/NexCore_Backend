'use strict';

const { MILESTONE_STATUSES } = require('../../constants/projects');

/** Entrega planificada de un proyecto (hito). */
module.exports = (sequelize, DataTypes) => {
  const ProjectMilestone = sequelize.define(
    'ProjectMilestone',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      projectId: { type: DataTypes.UUID, allowNull: false, field: 'project_id' },
      title: { type: DataTypes.STRING(160), allowNull: false },
      description: { type: DataTypes.STRING(1000) },
      dueDate: { type: DataTypes.DATEONLY, allowNull: false, field: 'due_date' },
      status: { type: DataTypes.ENUM(...MILESTONE_STATUSES), allowNull: false, defaultValue: 'pending' },
      deliveredAt: { type: DataTypes.DATEONLY, field: 'delivered_at' },
    },
    { tableName: 'project_milestones' }
  );

  ProjectMilestone.associate = (models) => {
    ProjectMilestone.belongsTo(models.Project, { foreignKey: 'projectId', as: 'project' });
  };

  return ProjectMilestone;
};
