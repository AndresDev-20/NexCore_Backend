'use strict';

const { PROJECT_STATUSES } = require('../../constants/projects');

/** Un cambio de estado de un proyecto (el primero, con from_status NULL, es la creación). */
module.exports = (sequelize, DataTypes) => {
  const ProjectStatusHistory = sequelize.define(
    'ProjectStatusHistory',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      projectId: { type: DataTypes.UUID, allowNull: false, field: 'project_id' },
      fromStatus: { type: DataTypes.ENUM(...PROJECT_STATUSES), field: 'from_status' },
      toStatus: { type: DataTypes.ENUM(...PROJECT_STATUSES), allowNull: false, field: 'to_status' },
      note: { type: DataTypes.STRING(500) },
      changedByUserId: { type: DataTypes.UUID, field: 'changed_by_user_id' },
      changedAt: { type: DataTypes.DATE(3), allowNull: false, defaultValue: DataTypes.NOW, field: 'changed_at' },
    },
    { tableName: 'project_status_history', timestamps: false }
  );

  ProjectStatusHistory.associate = (models) => {
    ProjectStatusHistory.belongsTo(models.User, { foreignKey: 'changedByUserId', as: 'changedBy' });
  };

  return ProjectStatusHistory;
};
