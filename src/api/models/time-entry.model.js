'use strict';

/** Horas trabajadas por un colaborador en un proyecto. Costos DECIMAL como texto. */
module.exports = (sequelize, DataTypes) => {
  const TimeEntry = sequelize.define(
    'TimeEntry',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      employeeId: { type: DataTypes.UUID, allowNull: false, field: 'employee_id' },
      projectId: { type: DataTypes.UUID, allowNull: false, field: 'project_id' },
      taskId: { type: DataTypes.UUID, field: 'task_id' },
      workDate: { type: DataTypes.DATEONLY, allowNull: false, field: 'work_date' },
      minutes: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: false },
      description: { type: DataTypes.STRING(500) },
      billable: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      hourlyCost: { type: DataTypes.DECIMAL(18, 2), field: 'hourly_cost' },
      costAmount: { type: DataTypes.DECIMAL(18, 2), field: 'cost_amount' },
      createdByUserId: { type: DataTypes.UUID, field: 'created_by_user_id' },
    },
    { tableName: 'time_entries' }
  );

  TimeEntry.associate = (models) => {
    TimeEntry.belongsTo(models.Employee, { foreignKey: 'employeeId', as: 'employee' });
    TimeEntry.belongsTo(models.Project, { foreignKey: 'projectId', as: 'project' });
    TimeEntry.belongsTo(models.Task, { foreignKey: 'taskId', as: 'task' });
  };

  return TimeEntry;
};
