'use strict';

/**
 * Estados automáticos y webhooks de licencias (Fase 23, tarea 23.4).
 *
 * - `company_settings.license_grace_days` (0–90, 10 por defecto): días de
 *   gracia desde el vencimiento de un cobro antes de suspender la licencia.
 * - `recurring_services.license_id`: la licencia que cobra ese servicio. Al
 *   cambiar de plan se crea otro servicio; con este vínculo, los cobros
 *   vencidos de servicios anteriores también cuentan. SET NULL.
 * - `license_webhook_deliveries`: avisos a los productos (bandeja de salida).
 *   Se crean en la misma transacción que el cambio de la licencia y se envían
 *   después, con reintentos: `pending` → `delivered` o `failed` (agotados).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('company_settings', 'license_grace_days', {
      type: Sequelize.SMALLINT.UNSIGNED,
      allowNull: false,
      defaultValue: 10,
    });
    try {
      await queryInterface.sequelize.query('ALTER TABLE company_settings ADD CONSTRAINT company_settings_license_grace CHECK (license_grace_days <= 90)');
      await queryInterface.addColumn('recurring_services', 'license_id', {
        type: Sequelize.UUID,
        allowNull: true,
        references: { model: 'licenses', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      });
      await queryInterface.addIndex('recurring_services', ['license_id'], { name: 'recurring_services_license_idx' });

      await queryInterface.createTable('license_webhook_deliveries', {
        id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
        company_id: { type: Sequelize.UUID, allowNull: false, references: { model: 'companies', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'RESTRICT' },
        installation_id: {
          type: Sequelize.UUID,
          allowNull: false,
          references: { model: 'product_installations', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'RESTRICT',
        },
        license_id: { type: Sequelize.UUID, allowNull: true, references: { model: 'licenses', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'SET NULL' },
        tenant_ref: { type: Sequelize.STRING(100), allowNull: false },
        event: { type: Sequelize.STRING(40), allowNull: false },
        status: { type: Sequelize.ENUM('pending', 'delivered', 'failed'), allowNull: false, defaultValue: 'pending' },
        attempts: { type: Sequelize.TINYINT.UNSIGNED, allowNull: false, defaultValue: 0 },
        next_attempt_at: { type: Sequelize.DATE(3), allowNull: true },
        last_attempt_at: { type: Sequelize.DATE(3), allowNull: true },
        last_status_code: { type: Sequelize.SMALLINT.UNSIGNED, allowNull: true },
        last_error: { type: Sequelize.STRING(300), allowNull: true },
        delivered_at: { type: Sequelize.DATE(3), allowNull: true },
        created_at: { type: Sequelize.DATE(3), allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP(3)') },
        updated_at: { type: Sequelize.DATE(3), allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP(3)') },
      });
      await queryInterface.addIndex('license_webhook_deliveries', ['status', 'next_attempt_at'], { name: 'license_webhooks_pending_idx' });
      await queryInterface.addIndex('license_webhook_deliveries', ['installation_id', 'created_at'], { name: 'license_webhooks_installation_idx' });
    } catch (error) {
      await queryInterface.sequelize.query('DROP TABLE IF EXISTS license_webhook_deliveries');
      const [cols] = await queryInterface.sequelize.query("SHOW COLUMNS FROM recurring_services LIKE 'license_id'");
      if (cols.length) await queryInterface.removeColumn('recurring_services', 'license_id');
      await queryInterface.removeColumn('company_settings', 'license_grace_days');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query('DROP TABLE IF EXISTS license_webhook_deliveries');
    // removeColumn quita también la llave foránea; su índice se va con la columna.
    await queryInterface.removeColumn('recurring_services', 'license_id');
    await queryInterface.sequelize.query('ALTER TABLE company_settings DROP CHECK company_settings_license_grace');
    await queryInterface.removeColumn('company_settings', 'license_grace_days');
  },
};
