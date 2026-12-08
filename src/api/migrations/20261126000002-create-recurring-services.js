'use strict';

/**
 * Servicios recurrentes (Fase 17, tarea 17.2): lo que se cobra periódicamente
 * dentro de un contrato (mantenimiento mensual, hosting anual…).
 *
 * - Importe por período: subtotal + IVA (total > 0), en una moneda.
 * - Periodicidad mensual, trimestral, semestral o anual. Los períodos se
 *   cuentan desde `start_date`: el período k empieza en start_date + k × meses
 *   (con el último día del mes cuando no existe, p. ej. 31 → 28 de febrero).
 * - `next_period_index` = el próximo período por cobrar (0 = el primero) y
 *   `next_billing_date` = su fecha de inicio (se guarda para consultar rápido;
 *   NULL si ya pasó la fecha de fin). Los cobros los genera la tarea 17.3.
 * - Estados: active ↔ paused (con fecha) → ended (final, con fecha).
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

    await queryInterface.createTable('recurring_services', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: fk('companies', { nullable: false }),
      contract_id: fk('contracts', { nullable: false }),
      name: { type: Sequelize.STRING(150), allowNull: false },
      description: { type: Sequelize.STRING(500), allowNull: true },
      category_id: fk('categories', { nullable: false }),
      subtotal: { type: Sequelize.DECIMAL(18, 2), allowNull: false },
      tax_amount: { type: Sequelize.DECIMAL(18, 2), allowNull: false, defaultValue: 0 },
      currency_code: {
        type: Sequelize.CHAR(3),
        allowNull: false,
        references: { model: 'currencies', key: 'code' },
        onUpdate: 'RESTRICT',
        onDelete: 'RESTRICT',
      },
      billing_cycle: { type: Sequelize.ENUM('monthly', 'quarterly', 'semiannual', 'annual'), allowNull: false },
      start_date: { type: Sequelize.DATEONLY, allowNull: false },
      end_date: { type: Sequelize.DATEONLY, allowNull: true },
      next_period_index: { type: Sequelize.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
      next_billing_date: { type: Sequelize.DATEONLY, allowNull: true },
      status: { type: Sequelize.ENUM('active', 'paused', 'ended'), allowNull: false, defaultValue: 'active' },
      paused_on: { type: Sequelize.DATEONLY, allowNull: true },
      ended_on: { type: Sequelize.DATEONLY, allowNull: true },
      notes: { type: Sequelize.STRING(1000), allowNull: true },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
    });

    try {
      await queryInterface.addIndex('recurring_services', ['company_id', 'contract_id'], { name: 'recurring_services_contract_idx' });
      await queryInterface.addIndex('recurring_services', ['company_id', 'status', 'next_billing_date'], { name: 'recurring_services_billing_idx' });
      const checks = {
        recurring_services_amounts: 'subtotal >= 0 AND tax_amount >= 0 AND subtotal + tax_amount > 0',
        recurring_services_dates: 'end_date IS NULL OR end_date >= start_date',
        recurring_services_paused: "(status = 'paused') = (paused_on IS NOT NULL)",
        recurring_services_ended: "(status = 'ended') = (ended_on IS NOT NULL)",
      };
      for (const [name, condition] of Object.entries(checks)) {
        await queryInterface.sequelize.query(`ALTER TABLE recurring_services ADD CONSTRAINT ${name} CHECK (${condition})`);
      }
    } catch (error) {
      await queryInterface.dropTable('recurring_services');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('recurring_services');
  },
};
