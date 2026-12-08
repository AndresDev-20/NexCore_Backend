'use strict';

/** Comentario de una tarea. */
module.exports = (sequelize, DataTypes) => {
  const TaskComment = sequelize.define(
    'TaskComment',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      taskId: { type: DataTypes.UUID, allowNull: false, field: 'task_id' },
      userId: { type: DataTypes.UUID, allowNull: false, field: 'user_id' },
      body: { type: DataTypes.TEXT, allowNull: false },
      editedAt: { type: DataTypes.DATE, field: 'edited_at' },
      // Con milisegundos (si no, Sequelize los recorta al guardar): conservan el orden de escritura.
      createdAt: { type: DataTypes.DATE(3), field: 'created_at' },
      updatedAt: { type: DataTypes.DATE(3), field: 'updated_at' },
    },
    { tableName: 'task_comments' }
  );

  TaskComment.associate = (models) => {
    TaskComment.belongsTo(models.Task, { foreignKey: 'taskId', as: 'task' });
    TaskComment.belongsTo(models.User, { foreignKey: 'userId', as: 'author' });
  };

  return TaskComment;
};
