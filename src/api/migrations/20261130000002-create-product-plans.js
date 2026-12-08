'use strict';

/**
 * Precios de los planes (Fase 23, tarea 23.1). Las funcionalidades y los
 * límites de cada plan vienen del manifiesto; el precio lo define Nexoon aquí.
 *
 * - Un precio por producto + plan + periodicidad + moneda (p. ej. Básico
 *   mensual en COP y Básico anual en USD).
 * - subtotal + IVA por período (total > 0) y categoría de INGRESO: es lo que
 *   copiará el servicio recurrente al activar una licencia (23.3).
 * - Activo o inactivo (no se borra). Cambiar un precio no cambia los
 *   servicios ya creados.
 * MySQL no admite CHECK sobre columnas con FK en CASCADE: todas RESTRICT.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const fk = (model, { nullable = true } = {}) => ({
      type: Sequelize.UUID,
      allowNull: nullable,
      references: { model, key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'RESTRICT',
    });

    await queryInterface.createTable('product_plans', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: fk('companies', { nullable: false }),
      product_id: fk('products', { nullable: false }),
      plan_code: { type: Sequelize.ENUM('basic', 'intermediate', 'advanced'), allowNull: false },
      billing_cycle: { type: Sequelize.ENUM('monthly', 'quarterly', 'semiannual', 'annual'), allowNull: false },
      currency_code: {
        type: Sequelize.CHAR(3),
        allowNull: false,
        references: { model: 'currencies', key: 'code' },
        onUpdate: 'RESTRICT',
        onDelete: 'RESTRICT',
      },
      subtotal: { type: Sequelize.DECIMAL(18, 2), allowNull: false },
      tax_amount: { type: Sequelize.DECIMAL(18, 2), allowNull: false, defaultValue: 0 },
      category_id: fk('categories', { nullable: false }),
      is_active: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
      notes: { type: Sequelize.STRING(500), allowNull: true },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
    });

    try {
      await queryInterface.addConstraint('product_plans', {
        fields: ['product_id', 'plan_code', 'billing_cycle', 'currency_code'],
        type: 'unique',
        name: 'product_plans_price_unique',
      });
      await queryInterface.addIndex('product_plans', ['company_id', 'product_id', 'is_active'], { name: 'product_plans_product_idx' });
      await queryInterface.sequelize.query(
        'ALTER TABLE product_plans ADD CONSTRAINT product_plans_amounts CHECK (subtotal >= 0 AND tax_amount >= 0 AND subtotal + tax_amount > 0)'
      );
    } catch (error) {
      await queryInterface.dropTable('product_plans');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('product_plans');
  },
};
