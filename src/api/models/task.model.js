'use strict';

const { TASK_PRIORITIES, TASK_STATUSES } = require('../../constants/tasks');

/** Tarea de un proyecto. Horas estimadas DECIMAL como texto. */
module.exports = (sequelize, DataTypes) => {
  const Task = sequelize.define(
    'Task',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      projectId: { type: DataTypes.UUID, allowNull: false, field: 'project_id' },
      title: { type: DataTypes.STRING(200), allowNull: false },
      description: { type: DataTypes.TEXT },
      status: { type: DataTypes.ENUM(...TASK_STATUSES), allowNull: false, defaultValue: 'pending' },
      priority: { type: DataTypes.ENUM(...TASK_PRIORITIES), allowNull: false, defaultValue: 'medium' },
      assigneeEmployeeId: { type: DataTypes.UUID, field: 'assignee_employee_id' },
      dueDate: { type: DataTypes.DATEONLY, field: 'due_date' },
      estimatedHours: { type: DataTypes.DECIMAL(7, 2), field: 'estimated_hours' },
      position: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      completedAt: { type: DataTypes.DATE, field: 'completed_at' },
      cancelledAt: { type: DataTypes.DATE, field: 'cancelled_at' },
      createdByUserId: { type: DataTypes.UUID, field: 'created_by_user_id' },
    },
    { tableName: 'tasks' }
  );

  Task.associate = (models) => {
    Task.belongsTo(models.Project, { foreignKey: 'projectId', as: 'project' });
    Task.belongsTo(models.Employee, { foreignKey: 'assigneeEmployeeId', as: 'assignee' });
    Task.belongsTo(models.User, { foreignKey: 'createdByUserId', as: 'createdBy' });
  };

  return Task;
};
