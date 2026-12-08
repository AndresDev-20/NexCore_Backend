'use strict';

/**
 * Licencias (Fase 23, tarea 23.3): el plan de cada tenant de una instalación.
 *
 * - `licenses`: tenant, producto, cliente, plan (`plan_code`) y el precio con
 *   que se cobra (`product_plan_id`), estado (`trial`, `active`, `past_due`,
 *   `suspended`, `cancelled`) y quién lo puso (`status_source`: manual o
 *   auto, este último desde 23.4). Las pagas cuelgan de un contrato y de un
 *   servicio recurrente (que genera los cobros); las de prueba no, y vencen
 *   en `trial_ends_on`.
 *   Un tenant tiene a lo sumo UNA licencia no cancelada: columna generada
 *   `open_tenant_id` (= tenant si no está cancelada) con índice único.
 * - `license_events`: historial de cada cambio (estado y plan, motivo,
 *   usuario o proceso). Nunca se modifica.
 * MySQL no admite CHECK sobre columnas con FK en CASCADE / SET NULL: las FK
 * usadas en CHECK son RESTRICT (también al actualizar).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const fk = (model, { nullable = true, onDelete = 'RESTRICT', onUpdate = 'CASCADE' } = {}) => ({
      type: Sequelize.UUID,
      allowNull: nullable,
      references: { model, key: 'id' },
      onUpdate,
      onDelete,
    });
    const timestamps = {
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
    };
    const STATUSES = ['trial', 'active', 'past_due', 'suspended', 'cancelled'];

    await queryInterface.createTable('licenses', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: fk('companies', { nullable: false }),
      product_id: fk('products', { nullable: false }),
      installation_id: fk('product_installations', { nullable: false }),
      tenant_id: fk('product_tenants', { nullable: false, onUpdate: 'RESTRICT' }),
      client_id: fk('clients', { nullable: false }),
      plan_code: { type: Sequelize.ENUM('basic', 'intermediate', 'advanced'), allowNull: false },
      product_plan_id: fk('product_plans', { onUpdate: 'RESTRICT' }),
      contract_id: fk('contracts', { onUpdate: 'RESTRICT' }),
      recurring_service_id: fk('recurring_services', { onUpdate: 'RESTRICT' }),
      status: { type: Sequelize.ENUM(...STATUSES), allowNull: false },
      status_source: { type: Sequelize.ENUM('manual', 'auto'), allowNull: false, defaultValue: 'manual' },
      starts_on: { type: Sequelize.DATEONLY, allowNull: false },
      trial_ends_on: { type: Sequelize.DATEONLY, allowNull: true },
      grace_until: { type: Sequelize.DATEONLY, allowNull: true },
      suspended_reason: { type: Sequelize.STRING(500), allowNull: true },
      cancelled_on: { type: Sequelize.DATEONLY, allowNull: true },
      cancellation_reason: { type: Sequelize.STRING(500), allowNull: true },
      notes: { type: Sequelize.STRING(1000), allowNull: true },
      ...timestamps,
    });

    try {
      await queryInterface.sequelize.query(
        "ALTER TABLE licenses ADD COLUMN open_tenant_id CHAR(36) BINARY GENERATED ALWAYS AS (IF(status <> 'cancelled', tenant_id, NULL)) VIRTUAL"
      );
      await queryInterface.addIndex('licenses', ['open_tenant_id'], { unique: true, name: 'licenses_open_tenant_unique' });
      await queryInterface.addIndex('licenses', ['company_id', 'status'], { name: 'licenses_status_idx' });
      await queryInterface.addIndex('licenses', ['company_id', 'client_id'], { name: 'licenses_client_idx' });
      await queryInterface.addIndex('licenses', ['company_id', 'product_id', 'status'], { name: 'licenses_product_idx' });
      await queryInterface.addIndex('licenses', ['installation_id'], { name: 'licenses_installation_idx' });
      await queryInterface.addIndex('licenses', ['recurring_service_id'], { name: 'licenses_service_idx' });
      const checks = {
        // Pagas: con contrato, servicio y precio. De prueba: solo con fecha de fin de la prueba.
        licenses_paid_links: '(contract_id IS NULL) = (recurring_service_id IS NULL) AND (recurring_service_id IS NULL) = (product_plan_id IS NULL)',
        licenses_trial: "(status <> 'trial') OR (trial_ends_on IS NOT NULL AND recurring_service_id IS NULL)",
        licenses_unpaid_needs_service: "status NOT IN ('active', 'past_due') OR recurring_service_id IS NOT NULL",
        licenses_grace: "(status = 'past_due') = (grace_until IS NOT NULL)",
        licenses_suspended: "(status = 'suspended') = (suspended_reason IS NOT NULL)",
        licenses_cancelled: "(status = 'cancelled') = (cancelled_on IS NOT NULL) AND (status = 'cancelled') = (cancellation_reason IS NOT NULL)",
      };
      for (const [name, condition] of Object.entries(checks)) {
        await queryInterface.sequelize.query(`ALTER TABLE licenses ADD CONSTRAINT ${name} CHECK (${condition})`);
      }

      await queryInterface.createTable('license_events', {
        id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
        company_id: fk('companies', { nullable: false }),
        license_id: fk('licenses', { nullable: false }),
        event: {
          type: Sequelize.ENUM('trial_started', 'activated', 'subscribed', 'plan_changed', 'suspended', 'reactivated', 'cancelled', 'past_due', 'recovered', 'auto_suspended'),
          allowNull: false,
        },
        from_status: { type: Sequelize.ENUM(...STATUSES), allowNull: true },
        to_status: { type: Sequelize.ENUM(...STATUSES), allowNull: false },
        from_plan: { type: Sequelize.ENUM('basic', 'intermediate', 'advanced'), allowNull: true },
        to_plan: { type: Sequelize.ENUM('basic', 'intermediate', 'advanced'), allowNull: false },
        reason: { type: Sequelize.STRING(500), allowNull: true },
        details: { type: Sequelize.JSON, allowNull: true },
        user_id: fk('users', { onDelete: 'SET NULL' }),
        occurred_at: { type: Sequelize.DATE(3), allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP(3)') },
      });
      await queryInterface.addIndex('license_events', ['license_id', 'occurred_at'], { name: 'license_events_license_idx' });
    } catch (error) {
      await queryInterface.sequelize.query('DROP TABLE IF EXISTS license_events');
      await queryInterface.sequelize.query('DROP TABLE IF EXISTS licenses');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('license_events');
    await queryInterface.dropTable('licenses');
  },
};
