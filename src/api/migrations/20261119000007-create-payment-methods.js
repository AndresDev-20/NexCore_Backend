'use strict';

/**
 * Métodos de pago: CÓMO se paga (transferencia, Nequi, efectivo...).
 * DÓNDE entra el dinero (cuentas bancarias, caja) se modelará en Finanzas.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('payment_methods', {
      id: {
        type: Sequelize.UUID,
        primaryKey: true,
        allowNull: false,
      },
      company_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'companies', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      name: {
        type: Sequelize.STRING(60),
        allowNull: false,
      },
      type: {
        type: Sequelize.ENUM('bank_transfer', 'cash', 'card', 'digital_wallet', 'online_payment', 'other'),
        allowNull: false,
      },
      description: {
        type: Sequelize.STRING(255),
        allowNull: true,
      },
      is_system: {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },
      is_active: {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: true,
      },
      sort_order: {
        type: Sequelize.SMALLINT.UNSIGNED,
        allowNull: false,
        defaultValue: 0,
      },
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

    await queryInterface.addConstraint('payment_methods', {
      fields: ['company_id', 'name'],
      type: 'unique',
      name: 'payment_methods_company_name_unique',
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('payment_methods');
  },
};
