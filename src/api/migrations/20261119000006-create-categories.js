'use strict';

/**
 * Categorías de ingresos y gastos, con un nivel de subcategorías.
 *
 * Unicidad: no puede haber dos categorías con el mismo nombre en el mismo
 * nivel (mismo tipo y mismo padre). MySQL trata los NULL como distintos en un
 * índice único, así que se usa la columna generada `parent_key`
 * (parent_id o '') para que también se respete en el primer nivel.
 * La intercalación utf8mb4_0900_ai_ci ignora mayúsculas y tildes:
 * "Publicidad" y "publicidad" se consideran el mismo nombre.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('categories', {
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
      type: {
        type: Sequelize.ENUM('income', 'expense'),
        allowNull: false,
      },
      // RESTRICT (no CASCADE): MySQL no admite CASCADE en la FK de una columna
      // usada por una columna generada (parent_key). Los UUID no cambian.
      parent_id: {
        type: Sequelize.UUID,
        allowNull: true,
        references: { model: 'categories', key: 'id' },
        onUpdate: 'RESTRICT',
        onDelete: 'RESTRICT',
      },
      name: {
        type: Sequelize.STRING(80),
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

    // En MySQL los cambios de estructura no son transaccionales: si algo falla
    // después de crear la tabla, se elimina para no dejarla a medias.
    try {
      await queryInterface.sequelize.query(
        "ALTER TABLE categories ADD COLUMN parent_key CHAR(36) AS (COALESCE(parent_id, '')) STORED NOT NULL AFTER parent_id"
      );
      await queryInterface.addConstraint('categories', {
        fields: ['company_id', 'type', 'parent_key', 'name'],
        type: 'unique',
        name: 'categories_unique_name_per_level',
      });
      await queryInterface.addIndex('categories', ['company_id', 'type', 'is_active'], {
        name: 'categories_company_type_active_idx',
      });
    } catch (error) {
      await queryInterface.dropTable('categories');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('categories');
  },
};
