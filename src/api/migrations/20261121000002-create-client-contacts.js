'use strict';

/**
 * Contactos de cada cliente (Fase 9, tarea 9.2).
 *
 * - Cada cliente tiene como máximo un contacto principal. La base lo garantiza
 *   con una columna generada (primary_client_id = client_id solo si es
 *   principal; NULL si no) y un índice único sobre ella: varios NULL están
 *   permitidos, dos principales del mismo cliente no.
 * - client_id usa ON UPDATE RESTRICT: MySQL no admite CASCADE en la FK de una
 *   columna usada por una columna generada (los UUID no cambian).
 * - Un cliente con contactos no se puede borrar (los clientes se archivan).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('client_contacts', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'companies', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      client_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'clients', key: 'id' },
        onUpdate: 'RESTRICT',
        onDelete: 'RESTRICT',
      },
      full_name: { type: Sequelize.STRING(120), allowNull: false },
      job_title: { type: Sequelize.STRING(100), allowNull: true },
      email: { type: Sequelize.STRING(160), allowNull: true },
      phone: { type: Sequelize.STRING(30), allowNull: true },
      is_primary: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      notes: { type: Sequelize.STRING(500), allowNull: true },
      // Milisegundos: "el contacto más antiguo" no debe empatar con otro del mismo segundo.
      created_at: {
        type: Sequelize.DATE(3),
        allowNull: false,
        defaultValue: Sequelize.literal('CURRENT_TIMESTAMP(3)'),
      },
      updated_at: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
      },
    });

    try {
      await queryInterface.sequelize.query(
        'ALTER TABLE client_contacts ADD COLUMN primary_client_id CHAR(36) AS (IF(is_primary, client_id, NULL)) STORED AFTER is_primary'
      );
      await queryInterface.addConstraint('client_contacts', {
        fields: ['primary_client_id'],
        type: 'unique',
        name: 'client_contacts_one_primary_per_client',
      });
      await queryInterface.addIndex('client_contacts', ['company_id', 'client_id'], {
        name: 'client_contacts_company_client_idx',
      });
    } catch (error) {
      // Los cambios de estructura en MySQL no son transaccionales: no dejar la tabla a medias.
      await queryInterface.dropTable('client_contacts');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('client_contacts');
  },
};
