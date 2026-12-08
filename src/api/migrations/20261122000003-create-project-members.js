'use strict';

/**
 * Equipo de cada proyecto (Fase 11, tarea 11.2).
 *
 * - Un colaborador está activo en el proyecto mientras left_at sea NULL. Al
 *   retirarlo se guarda la fecha de salida y la fila se conserva (historial).
 * - Un colaborador no puede estar activo dos veces en el mismo proyecto: lo
 *   garantiza la base con la columna generada active_employee_id
 *   (= employee_id solo si left_at es NULL) y un índice único sobre
 *   (project_id, active_employee_id). Puede volver a entrar después de salir.
 * - employee_id usa ON UPDATE RESTRICT porque lo usa la columna generada
 *   (MySQL no admite CASCADE ahí; los UUID no cambian).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('project_members', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'companies', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      project_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'projects', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      employee_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'employees', key: 'id' },
        onUpdate: 'RESTRICT',
        onDelete: 'RESTRICT',
      },
      role: { type: Sequelize.STRING(80), allowNull: true },
      joined_at: { type: Sequelize.DATEONLY, allowNull: false },
      left_at: { type: Sequelize.DATEONLY, allowNull: true },
      created_at: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
      },
      updated_at: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
      },
    });

    try {
      await queryInterface.sequelize.query(
        'ALTER TABLE project_members ADD COLUMN active_employee_id CHAR(36) AS (IF(left_at IS NULL, employee_id, NULL)) STORED AFTER left_at'
      );
      await queryInterface.addConstraint('project_members', {
        fields: ['project_id', 'active_employee_id'],
        type: 'unique',
        name: 'project_members_one_active_per_employee',
      });
      // Visibilidad: "¿en qué proyectos está activo este colaborador?"
      await queryInterface.addIndex('project_members', ['company_id', 'employee_id', 'left_at'], {
        name: 'project_members_employee_idx',
      });
      await queryInterface.sequelize.query(
        'ALTER TABLE project_members ADD CONSTRAINT project_members_dates_order CHECK (left_at IS NULL OR left_at >= joined_at)'
      );
    } catch (error) {
      // Los cambios de estructura en MySQL no son transaccionales: no dejar la tabla a medias.
      await queryInterface.dropTable('project_members');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('project_members');
  },
};
