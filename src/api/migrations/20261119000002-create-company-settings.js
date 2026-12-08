'use strict';

/** Preferencias de la empresa (relación 1 a 1 con companies). */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('company_settings', {
      company_id: {
        type: Sequelize.UUID,
        primaryKey: true,
        allowNull: false,
        references: { model: 'companies', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      default_payment_terms_days: {
        type: Sequelize.SMALLINT.UNSIGNED,
        allowNull: false,
        defaultValue: 30,
      },
      fiscal_year_start_month: {
        type: Sequelize.TINYINT.UNSIGNED,
        allowNull: false,
        defaultValue: 1,
      },
      project_code_prefix: {
        type: Sequelize.STRING(10),
        allowNull: false,
        defaultValue: 'PRJ-',
      },
      contract_code_prefix: {
        type: Sequelize.STRING(10),
        allowNull: false,
        defaultValue: 'CTR-',
      },
      receivable_code_prefix: {
        type: Sequelize.STRING(10),
        allowNull: false,
        defaultValue: 'CXC-',
      },
      payable_code_prefix: {
        type: Sequelize.STRING(10),
        allowNull: false,
        defaultValue: 'CXP-',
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
  },

  async down(queryInterface) {
    await queryInterface.dropTable('company_settings');
  },
};
