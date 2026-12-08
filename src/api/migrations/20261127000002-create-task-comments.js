'use strict';

/**
 * Comentarios de tareas (Fase 19, tarea 19.2). Al eliminar una tarea se van
 * sus comentarios (CASCADE). `edited_at` marca los comentarios editados.
 * Fechas con milisegundos para conservar el orden de escritura.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('task_comments', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'companies', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      task_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'tasks', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      user_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'users', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      body: { type: Sequelize.TEXT, allowNull: false },
      edited_at: { type: Sequelize.DATE, allowNull: true },
      // Con milisegundos: los comentarios se listan en el orden en que se escribieron.
      created_at: { type: Sequelize.DATE(3), allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP(3)') },
      updated_at: { type: Sequelize.DATE(3), allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP(3)') },
    });
    try {
      await queryInterface.addIndex('task_comments', ['company_id', 'task_id', 'created_at'], { name: 'task_comments_task_idx' });
    } catch (error) {
      await queryInterface.dropTable('task_comments');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('task_comments');
  },
};
