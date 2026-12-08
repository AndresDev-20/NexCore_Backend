'use strict';

const { VERSION_ENVIRONMENTS } = require('../../constants/projects');

/** Versión publicada de un proyecto. */
module.exports = (sequelize, DataTypes) => {
  const ProjectVersion = sequelize.define(
    'ProjectVersion',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      projectId: { type: DataTypes.UUID, allowNull: false, field: 'project_id' },
      version: { type: DataTypes.STRING(40), allowNull: false },
      environment: { type: DataTypes.ENUM(...VERSION_ENVIRONMENTS), allowNull: false, defaultValue: 'production' },
      releasedAt: { type: DataTypes.DATEONLY, allowNull: false, field: 'released_at' },
      notes: { type: DataTypes.STRING(2000) },
      releasedByUserId: { type: DataTypes.UUID, field: 'released_by_user_id' },
    },
    { tableName: 'project_versions' }
  );

  ProjectVersion.associate = (models) => {
    ProjectVersion.belongsTo(models.Project, { foreignKey: 'projectId', as: 'project' });
    ProjectVersion.belongsTo(models.User, { foreignKey: 'releasedByUserId', as: 'releasedBy' });
  };

  return ProjectVersion;
};
