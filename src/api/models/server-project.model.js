'use strict';

/** Porcentaje de un servidor asignado a un proyecto durante [validFrom, validTo] (validTo null = vigente). */
module.exports = (sequelize, DataTypes) => {
  const ServerProject = sequelize.define(
    'ServerProject',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      serverId: { type: DataTypes.UUID, allowNull: false, field: 'server_id' },
      projectId: { type: DataTypes.UUID, allowNull: false, field: 'project_id' },
      allocationPct: { type: DataTypes.DECIMAL(5, 2), allowNull: false, field: 'allocation_pct' },
      validFrom: { type: DataTypes.DATEONLY, allowNull: false, field: 'valid_from' },
      validTo: { type: DataTypes.DATEONLY, field: 'valid_to' },
      createdByUserId: { type: DataTypes.UUID, field: 'created_by_user_id' },
    },
    { tableName: 'server_projects' }
  );

  ServerProject.associate = (models) => {
    ServerProject.belongsTo(models.Server, { foreignKey: 'serverId', as: 'server' });
    ServerProject.belongsTo(models.Project, { foreignKey: 'projectId', as: 'project' });
    ServerProject.belongsTo(models.User, { foreignKey: 'createdByUserId', as: 'createdBy' });
  };

  return ServerProject;
};
