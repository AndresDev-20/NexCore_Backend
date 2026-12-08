'use strict';

/**
 * Productos y licencias (Fase 23, tarea 23.1): catálogo de productos y el
 * historial de sus manifiestos.
 *
 * - `products`: código único por empresa (el `productCode` del manifiesto),
 *   nombre, descripción, proyecto que lo desarrolla (opcional), estado
 *   (active / retired). Nada se borra.
 * - `product_manifests`: cada manifiesto distinto recibido (versión del
 *   producto, hash SHA-256 del contenido normalizado, contenido JSON
 *   validado). Nunca se modifica; el mismo contenido no se guarda dos veces
 *   (único producto + hash).
 * - `products.current_manifest_id`: el manifiesto vigente (el último NUEVO
 *   que llegó; reenviar uno conocido no lo cambia).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const fk = (model, { nullable = true, onDelete = 'RESTRICT' } = {}) => ({
      type: Sequelize.UUID,
      allowNull: nullable,
      references: { model, key: 'id' },
      onUpdate: 'CASCADE',
      onDelete,
    });
    const timestamps = {
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
    };

    await queryInterface.createTable('products', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: fk('companies', { nullable: false }),
      code: { type: Sequelize.STRING(40), allowNull: false },
      name: { type: Sequelize.STRING(120), allowNull: false },
      description: { type: Sequelize.STRING(1000), allowNull: true },
      project_id: fk('projects', { onDelete: 'SET NULL' }),
      status: { type: Sequelize.ENUM('active', 'retired'), allowNull: false, defaultValue: 'active' },
      retired_on: { type: Sequelize.DATEONLY, allowNull: true },
      ...timestamps,
    });

    try {
      await queryInterface.addConstraint('products', { fields: ['company_id', 'code'], type: 'unique', name: 'products_company_code_unique' });
      await queryInterface.addIndex('products', ['company_id', 'status', 'name'], { name: 'products_status_name_idx' });
      await queryInterface.addIndex('products', ['company_id', 'project_id'], { name: 'products_project_idx' });
      await queryInterface.sequelize.query(
        "ALTER TABLE products ADD CONSTRAINT products_retired CHECK ((status = 'retired') = (retired_on IS NOT NULL))"
      );

      await queryInterface.createTable('product_manifests', {
        id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
        company_id: fk('companies', { nullable: false }),
        product_id: fk('products', { nullable: false }),
        manifest_version: { type: Sequelize.TINYINT.UNSIGNED, allowNull: false },
        product_version: { type: Sequelize.STRING(40), allowNull: false },
        hash: { type: Sequelize.CHAR(64), allowNull: false },
        trial_days: { type: Sequelize.SMALLINT.UNSIGNED, allowNull: false },
        content: { type: Sequelize.JSON, allowNull: false },
        source: { type: Sequelize.ENUM('upload', 'installation'), allowNull: false },
        uploaded_by_user_id: fk('users', { onDelete: 'SET NULL' }),
        received_at: { type: Sequelize.DATE(3), allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP(3)') },
        ...timestamps,
      });
      await queryInterface.addConstraint('product_manifests', { fields: ['product_id', 'hash'], type: 'unique', name: 'product_manifests_product_hash_unique' });
      await queryInterface.addIndex('product_manifests', ['company_id', 'product_id', 'received_at'], { name: 'product_manifests_received_idx' });

      await queryInterface.addColumn('products', 'current_manifest_id', {
        ...fk('product_manifests', { onDelete: 'SET NULL' }),
      });
    } catch (error) {
      await queryInterface.sequelize.query('SET FOREIGN_KEY_CHECKS = 0');
      await queryInterface.sequelize.query('DROP TABLE IF EXISTS product_manifests');
      await queryInterface.sequelize.query('DROP TABLE IF EXISTS products');
      await queryInterface.sequelize.query('SET FOREIGN_KEY_CHECKS = 1');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('products', 'current_manifest_id');
    await queryInterface.dropTable('product_manifests');
    await queryInterface.dropTable('products');
  },
};
