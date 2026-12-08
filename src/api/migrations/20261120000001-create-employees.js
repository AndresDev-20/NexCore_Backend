'use strict';

/**
 * Colaboradores del equipo de Nexoon.
 *
 * - Un colaborador puede tener o no usuario de NexCore (user_id opcional);
 *   un usuario se vincula como máximo a un colaborador.
 * - hourly_cost: costo por hora en la MONEDA BASE de la empresa (decisión
 *   Fase 7). Lo usarán Tareas/horas y la rentabilidad de proyectos.
 * - No se borran: se desactivan con fecha de retiro.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('employees', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'companies', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      user_id: {
        type: Sequelize.UUID,
        allowNull: true,
        references: { model: 'users', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
      full_name: { type: Sequelize.STRING(120), allowNull: false },
      document_type: {
        type: Sequelize.ENUM('CC', 'CE', 'NIT', 'PASSPORT', 'OTHER'),
        allowNull: true,
      },
      document_number: { type: Sequelize.STRING(40), allowNull: true },
      position: { type: Sequelize.STRING(100), allowNull: false },
      employment_type: {
        type: Sequelize.ENUM('employee', 'contractor', 'freelance'),
        allowNull: false,
      },
      status: {
        type: Sequelize.ENUM('active', 'inactive'),
        allowNull: false,
        defaultValue: 'active',
      },
      hire_date: { type: Sequelize.DATEONLY, allowNull: false },
      end_date: { type: Sequelize.DATEONLY, allowNull: true },
      email: { type: Sequelize.STRING(160), allowNull: true },
      phone: { type: Sequelize.STRING(30), allowNull: true },
      hourly_cost: { type: Sequelize.DECIMAL(18, 2), allowNull: true },
      notes: { type: Sequelize.STRING(500), allowNull: true },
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
      // Un usuario solo puede ser un colaborador (varios NULL están permitidos).
      await queryInterface.addConstraint('employees', {
        fields: ['company_id', 'user_id'],
        type: 'unique',
        name: 'employees_company_user_unique',
      });
      // El mismo documento no puede registrarse dos veces.
      await queryInterface.addConstraint('employees', {
        fields: ['company_id', 'document_type', 'document_number'],
        type: 'unique',
        name: 'employees_company_document_unique',
      });
      await queryInterface.addIndex('employees', ['company_id', 'status'], {
        name: 'employees_company_status_idx',
      });
      await queryInterface.sequelize.query(
        'ALTER TABLE employees ADD CONSTRAINT employees_hourly_cost_non_negative CHECK (hourly_cost IS NULL OR hourly_cost >= 0)'
      );
      await queryInterface.sequelize.query(
        'ALTER TABLE employees ADD CONSTRAINT employees_dates_order CHECK (end_date IS NULL OR end_date >= hire_date)'
      );
    } catch (error) {
      // Los cambios de estructura en MySQL no son transaccionales: no dejar la tabla a medias.
      await queryInterface.dropTable('employees');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('employees');
  },
};
