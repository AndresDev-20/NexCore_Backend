'use strict';

/**
 * Empresas (tenants). Toda tabla de negocio tendrá company_id apuntando aquí.
 * Inicialmente solo existirá Nexoon.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('companies', {
      id: {
        type: Sequelize.UUID,
        primaryKey: true,
        allowNull: false,
      },
      name: {
        type: Sequelize.STRING(120),
        allowNull: false,
      },
      slug: {
        type: Sequelize.STRING(60),
        allowNull: false,
        unique: true,
      },
      legal_name: {
        type: Sequelize.STRING(180),
        allowNull: true,
      },
      tax_id: {
        type: Sequelize.STRING(40),
        allowNull: true,
      },
      country_code: {
        type: Sequelize.CHAR(2),
        allowNull: false,
        defaultValue: 'CO',
      },
      base_currency: {
        type: Sequelize.CHAR(3),
        allowNull: false,
        defaultValue: 'COP',
      },
      timezone: {
        type: Sequelize.STRING(60),
        allowNull: false,
        defaultValue: 'America/Bogota',
      },
      status: {
        type: Sequelize.ENUM('active', 'suspended'),
        allowNull: false,
        defaultValue: 'active',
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
    await queryInterface.dropTable('companies');
  },
};
