'use strict';

/**
 * Tareas (Fase 19, tarea 19.1): trabajo por hacer dentro de un proyecto.
 *
 * - Siempre de un proyecto (las internas van en un proyecto propio).
 * - Responsable opcional: un colaborador (miembro del proyecto; lo valida el servicio).
 * - Estado y posición dentro de su columna del tablero (Kanban).
 * - Completada ⇔ con fecha de completada; cancelada ⇔ con fecha de cancelación.
 * - Horas estimadas > 0 si se indican.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const fk = (model, { nullable = true, onDelete = 'RESTRICT' } = {}) => ({
      type: Sequelize.UUID,
      allowNull: nullable,
      references: { model, key: 'id' },
      onUpdate: 'CASCADE',
      onDelete,
    });

    await queryInterface.createTable('tasks', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: fk('companies', { nullable: false }),
      project_id: fk('projects', { nullable: false }),
      title: { type: Sequelize.STRING(200), allowNull: false },
      description: { type: Sequelize.TEXT, allowNull: true },
      status: { type: Sequelize.ENUM('pending', 'in_progress', 'in_review', 'done', 'cancelled'), allowNull: false, defaultValue: 'pending' },
      priority: { type: Sequelize.ENUM('low', 'medium', 'high', 'urgent'), allowNull: false, defaultValue: 'medium' },
      assignee_employee_id: fk('employees'),
      due_date: { type: Sequelize.DATEONLY, allowNull: true },
      estimated_hours: { type: Sequelize.DECIMAL(7, 2), allowNull: true },
      position: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
      completed_at: { type: Sequelize.DATE, allowNull: true },
      cancelled_at: { type: Sequelize.DATE, allowNull: true },
      created_by_user_id: fk('users', { onDelete: 'SET NULL' }),
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
    });

    try {
      await queryInterface.addIndex('tasks', ['company_id', 'project_id', 'status', 'position'], { name: 'tasks_board_idx' });
      await queryInterface.addIndex('tasks', ['company_id', 'assignee_employee_id', 'status'], { name: 'tasks_assignee_idx' });
      await queryInterface.addIndex('tasks', ['company_id', 'due_date'], { name: 'tasks_due_idx' });
      const checks = {
        tasks_completed: "(status = 'done') = (completed_at IS NOT NULL)",
        tasks_cancelled: "(status = 'cancelled') = (cancelled_at IS NOT NULL)",
        tasks_estimate: 'estimated_hours IS NULL OR estimated_hours > 0',
      };
      for (const [name, condition] of Object.entries(checks)) {
        await queryInterface.sequelize.query(`ALTER TABLE tasks ADD CONSTRAINT ${name} CHECK (${condition})`);
      }
    } catch (error) {
      await queryInterface.dropTable('tasks');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('tasks');
  },
};
