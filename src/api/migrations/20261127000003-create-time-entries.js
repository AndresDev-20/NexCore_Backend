'use strict';

/**
 * Registro de horas (Fase 19, tarea 19.3).
 *
 * - Colaborador, proyecto, tarea opcional (del mismo proyecto), fecha y minutos
 *   (1 a 1440).
 * - `hourly_cost`: el costo por hora del colaborador CONGELADO al registrar
 *   (si después cambia, estas horas conservan el anterior); `cost_amount` =
 *   minutos × costo / 60, redondeado a 2 decimales. Ambos vacíos si el
 *   colaborador no tenía costo (las horas se cuentan, el costo no se inventa).
 * - La tarea no se puede eliminar mientras tenga horas (FK RESTRICT).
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

    await queryInterface.createTable('time_entries', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: fk('companies', { nullable: false }),
      employee_id: fk('employees', { nullable: false }),
      project_id: fk('projects', { nullable: false }),
      task_id: fk('tasks'),
      work_date: { type: Sequelize.DATEONLY, allowNull: false },
      minutes: { type: Sequelize.SMALLINT.UNSIGNED, allowNull: false },
      description: { type: Sequelize.STRING(500), allowNull: true },
      billable: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      hourly_cost: { type: Sequelize.DECIMAL(18, 2), allowNull: true },
      cost_amount: { type: Sequelize.DECIMAL(18, 2), allowNull: true },
      created_by_user_id: fk('users', { onDelete: 'SET NULL' }),
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
    });

    try {
      await queryInterface.addIndex('time_entries', ['company_id', 'project_id', 'work_date'], { name: 'time_entries_project_idx' });
      await queryInterface.addIndex('time_entries', ['company_id', 'employee_id', 'work_date'], { name: 'time_entries_employee_idx' });
      await queryInterface.addIndex('time_entries', ['company_id', 'task_id'], { name: 'time_entries_task_idx' });
      const checks = {
        time_entries_minutes: 'minutes BETWEEN 1 AND 1440',
        time_entries_cost: '(hourly_cost IS NULL) = (cost_amount IS NULL) AND (hourly_cost IS NULL OR (hourly_cost >= 0 AND cost_amount >= 0))',
      };
      for (const [name, condition] of Object.entries(checks)) {
        await queryInterface.sequelize.query(`ALTER TABLE time_entries ADD CONSTRAINT ${name} CHECK (${condition})`);
      }
    } catch (error) {
      await queryInterface.dropTable('time_entries');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('time_entries');
  },
};
