'use strict';

/**
 * Consecutivos por empresa (Fase 11, tarea 11.1): PRJ-0001, CTR-0001…
 *
 * Una fila por (empresa, nombre del consecutivo) con el próximo número a
 * entregar. El servicio la bloquea (SELECT … FOR UPDATE) dentro de la
 * transacción que crea el registro: dos creaciones simultáneas nunca reciben
 * el mismo número.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('company_sequences', {
      company_id: {
        type: Sequelize.UUID,
        allowNull: false,
        primaryKey: true,
        references: { model: 'companies', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      name: { type: Sequelize.STRING(40), allowNull: false, primaryKey: true },
      next_value: { type: Sequelize.INTEGER.UNSIGNED, allowNull: false, defaultValue: 1 },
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
  },

  async down(queryInterface) {
    await queryInterface.dropTable('company_sequences');
  },
};
