'use strict';

/**
 * Entregas (hitos) y versiones de los proyectos (Fase 11, tarea 11.3).
 *
 * project_milestones: entregas planificadas con fecha estimada; al entregarse
 * guardan la fecha real. La base exige que delivered_at exista solo si el
 * estado es 'delivered'.
 *
 * project_versions: versiones publicadas (1.2.0), con fecha, ambiente, notas y
 * quién la publicó. El número no se repite dentro del proyecto. No se borran:
 * son el historial de lo que se ha entregado.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const companyFk = {
      type: Sequelize.UUID,
      allowNull: false,
      references: { model: 'companies', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'RESTRICT',
    };
    const projectFk = {
      type: Sequelize.UUID,
      allowNull: false,
      references: { model: 'projects', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'RESTRICT',
    };
    const timestamps = {
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
    };

    await queryInterface.createTable('project_milestones', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: companyFk,
      project_id: projectFk,
      title: { type: Sequelize.STRING(160), allowNull: false },
      description: { type: Sequelize.STRING(1000), allowNull: true },
      due_date: { type: Sequelize.DATEONLY, allowNull: false },
      status: {
        type: Sequelize.ENUM('pending', 'delivered', 'cancelled'),
        allowNull: false,
        defaultValue: 'pending',
      },
      delivered_at: { type: Sequelize.DATEONLY, allowNull: true },
      ...timestamps,
    });

    try {
      await queryInterface.addIndex('project_milestones', ['company_id', 'project_id', 'due_date'], {
        name: 'project_milestones_project_idx',
      });
      // Agenda de entregas de toda la empresa (pendientes por fecha).
      await queryInterface.addIndex('project_milestones', ['company_id', 'status', 'due_date'], {
        name: 'project_milestones_status_idx',
      });
      await queryInterface.sequelize.query(
        "ALTER TABLE project_milestones ADD CONSTRAINT project_milestones_delivered_matches_status CHECK ((status = 'delivered') = (delivered_at IS NOT NULL))"
      );

      await queryInterface.createTable('project_versions', {
        id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
        company_id: companyFk,
        project_id: projectFk,
        version: { type: Sequelize.STRING(40), allowNull: false },
        environment: {
          type: Sequelize.ENUM('production', 'staging', 'development'),
          allowNull: false,
          defaultValue: 'production',
        },
        released_at: { type: Sequelize.DATEONLY, allowNull: false },
        notes: { type: Sequelize.STRING(2000), allowNull: true },
        released_by_user_id: {
          type: Sequelize.UUID,
          allowNull: true,
          references: { model: 'users', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'SET NULL',
        },
        ...timestamps,
      });
      await queryInterface.addConstraint('project_versions', {
        fields: ['project_id', 'version'],
        type: 'unique',
        name: 'project_versions_project_version_unique',
      });
      await queryInterface.addIndex('project_versions', ['company_id', 'project_id', 'released_at'], {
        name: 'project_versions_project_idx',
      });
    } catch (error) {
      // Los cambios de estructura en MySQL no son transaccionales: no dejar tablas a medias.
      await queryInterface.dropTable('project_versions').catch(() => {});
      await queryInterface.dropTable('project_milestones');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('project_versions');
    await queryInterface.dropTable('project_milestones');
  },
};
