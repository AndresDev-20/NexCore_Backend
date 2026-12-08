'use strict';

/**
 * Tablas pivote:
 * - role_permissions: qué permisos tiene cada rol.
 * - user_roles: qué roles tiene cada usuario (un usuario puede tener varios).
 * Clave primaria compuesta: imposible duplicar una asignación.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('role_permissions', {
      role_id: {
        type: Sequelize.UUID,
        allowNull: false,
        primaryKey: true,
        references: { model: 'roles', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      permission_id: {
        type: Sequelize.UUID,
        allowNull: false,
        primaryKey: true,
        references: { model: 'permissions', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      created_at: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
      },
    });

    await queryInterface.createTable('user_roles', {
      user_id: {
        type: Sequelize.UUID,
        allowNull: false,
        primaryKey: true,
        references: { model: 'users', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      role_id: {
        type: Sequelize.UUID,
        allowNull: false,
        primaryKey: true,
        references: { model: 'roles', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      created_at: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
      },
    });

    // Para responder rápido "¿qué usuarios tienen este rol?"
    await queryInterface.addIndex('user_roles', ['role_id'], { name: 'user_roles_role_idx' });
    await queryInterface.addIndex('role_permissions', ['permission_id'], {
      name: 'role_permissions_permission_idx',
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('user_roles');
    await queryInterface.dropTable('role_permissions');
  },
};
