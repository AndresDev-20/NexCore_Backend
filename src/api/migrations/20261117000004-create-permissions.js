'use strict';

/**
 * Catálogo global de permisos (iguales para todas las empresas).
 * key sigue el formato "modulo.accion": finance.read, projects.create...
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('permissions', {
      id: {
        type: Sequelize.UUID,
        primaryKey: true,
        allowNull: false,
      },
      key: {
        type: Sequelize.STRING(80),
        allowNull: false,
        unique: true,
      },
      module: {
        type: Sequelize.STRING(40),
        allowNull: false,
      },
      description: {
        type: Sequelize.STRING(255),
        allowNull: false,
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

    await queryInterface.addIndex('permissions', ['module'], { name: 'permissions_module_idx' });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('permissions');
  },
};
