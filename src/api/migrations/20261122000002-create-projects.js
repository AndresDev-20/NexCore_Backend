'use strict';

/**
 * Proyectos y productos de Nexoon (Fase 11, tarea 11.1).
 *
 * - code: consecutivo inmutable (PRJ-0001), único por empresa.
 * - client_id opcional: los productos propios de Nexoon no tienen cliente.
 * - opportunity_id opcional: la oportunidad ganada que originó el proyecto.
 * - development_price: un solo valor y su moneda (decisión Fase 11); las cuotas
 *   reales serán cuentas por cobrar en Finanzas. Solo lo ve `projects.financial`.
 * - technologies: lista de etiquetas (JSON).
 * - No se borran: se archivan. Cada cambio de estado queda en
 *   project_status_history.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('projects', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'companies', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      code: { type: Sequelize.STRING(20), allowNull: false },
      name: { type: Sequelize.STRING(160), allowNull: false },
      description: { type: Sequelize.STRING(2000), allowNull: true },
      category: {
        type: Sequelize.ENUM(
          'custom_software', 'business_system', 'automation', 'ai_chatbot', 'integration_api',
          'whatsapp', 'website', 'own_product', 'other'
        ),
        allowNull: false,
      },
      client_id: {
        type: Sequelize.UUID,
        allowNull: true,
        references: { model: 'clients', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      opportunity_id: {
        type: Sequelize.UUID,
        allowNull: true,
        references: { model: 'opportunities', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
      status: {
        type: Sequelize.ENUM(
          'idea', 'quotation', 'approved', 'development', 'testing', 'production',
          'maintenance', 'suspended', 'finished', 'cancelled'
        ),
        allowNull: false,
        defaultValue: 'idea',
      },
      priority: {
        type: Sequelize.ENUM('low', 'medium', 'high', 'critical'),
        allowNull: false,
        defaultValue: 'medium',
      },
      manager_employee_id: {
        type: Sequelize.UUID,
        allowNull: true,
        references: { model: 'employees', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
      start_date: { type: Sequelize.DATEONLY, allowNull: true },
      estimated_delivery_date: { type: Sequelize.DATEONLY, allowNull: true },
      actual_delivery_date: { type: Sequelize.DATEONLY, allowNull: true },
      technologies: { type: Sequelize.JSON, allowNull: true },
      repository_url: { type: Sequelize.STRING(300), allowNull: true },
      production_url: { type: Sequelize.STRING(300), allowNull: true },
      development_price: { type: Sequelize.DECIMAL(18, 2), allowNull: true },
      currency_code: {
        type: Sequelize.CHAR(3),
        allowNull: false,
        references: { model: 'currencies', key: 'code' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      archived_at: { type: Sequelize.DATE, allowNull: true },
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
      await queryInterface.addConstraint('projects', {
        fields: ['company_id', 'code'],
        type: 'unique',
        name: 'projects_company_code_unique',
      });
      await queryInterface.addIndex('projects', ['company_id', 'status'], { name: 'projects_company_status_idx' });
      await queryInterface.addIndex('projects', ['company_id', 'client_id'], { name: 'projects_company_client_idx' });
      await queryInterface.addIndex('projects', ['company_id', 'manager_employee_id'], { name: 'projects_company_manager_idx' });
      await queryInterface.addIndex('projects', ['company_id', 'archived_at'], { name: 'projects_company_archived_idx' });
      const checks = {
        projects_price_non_negative: 'development_price IS NULL OR development_price >= 0',
        projects_estimated_after_start: 'start_date IS NULL OR estimated_delivery_date IS NULL OR estimated_delivery_date >= start_date',
        projects_actual_after_start: 'start_date IS NULL OR actual_delivery_date IS NULL OR actual_delivery_date >= start_date',
      };
      for (const [name, condition] of Object.entries(checks)) {
        await queryInterface.sequelize.query(`ALTER TABLE projects ADD CONSTRAINT ${name} CHECK (${condition})`);
      }

      await queryInterface.createTable('project_status_history', {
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
        // NULL en el primer registro (creación del proyecto).
        from_status: {
          type: Sequelize.ENUM(
            'idea', 'quotation', 'approved', 'development', 'testing', 'production',
            'maintenance', 'suspended', 'finished', 'cancelled'
          ),
          allowNull: true,
        },
        to_status: {
          type: Sequelize.ENUM(
            'idea', 'quotation', 'approved', 'development', 'testing', 'production',
            'maintenance', 'suspended', 'finished', 'cancelled'
          ),
          allowNull: false,
        },
        note: { type: Sequelize.STRING(500), allowNull: true },
        changed_by_user_id: {
          type: Sequelize.UUID,
          allowNull: true,
          references: { model: 'users', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'SET NULL',
        },
        // Milisegundos: varios cambios en el mismo segundo conservan su orden.
        changed_at: {
          type: Sequelize.DATE(3),
          allowNull: false,
          defaultValue: Sequelize.literal('CURRENT_TIMESTAMP(3)'),
        },
      });
      await queryInterface.addIndex('project_status_history', ['company_id', 'project_id', 'changed_at'], {
        name: 'project_status_history_project_idx',
      });
    } catch (error) {
      // Los cambios de estructura en MySQL no son transaccionales: no dejar tablas a medias.
      await queryInterface.dropTable('project_status_history').catch(() => {});
      await queryInterface.dropTable('projects');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('project_status_history');
    await queryInterface.dropTable('projects');
  },
};
