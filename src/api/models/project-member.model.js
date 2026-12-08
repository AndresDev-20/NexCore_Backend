'use strict';

/**
 * Miembro del equipo de un proyecto. `active_employee_id` es una columna
 * generada por la base (un colaborador activo una sola vez por proyecto): no
 * se declara aquí para que Sequelize nunca intente escribirla.
 */
module.exports = (sequelize, DataTypes) => {
  const ProjectMember = sequelize.define(
    'ProjectMember',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      projectId: { type: DataTypes.UUID, allowNull: false, field: 'project_id' },
      employeeId: { type: DataTypes.UUID, allowNull: false, field: 'employee_id' },
      role: { type: DataTypes.STRING(80) },
      joinedAt: { type: DataTypes.DATEONLY, allowNull: false, field: 'joined_at' },
      leftAt: { type: DataTypes.DATEONLY, field: 'left_at' },
    },
    { tableName: 'project_members' }
  );

  ProjectMember.associate = (models) => {
    ProjectMember.belongsTo(models.Project, { foreignKey: 'projectId', as: 'project' });
    ProjectMember.belongsTo(models.Employee, { foreignKey: 'employeeId', as: 'employee' });
  };

  return ProjectMember;
};
