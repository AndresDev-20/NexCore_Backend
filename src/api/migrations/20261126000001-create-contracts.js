'use strict';

/**
 * Contratos (Fase 17, tarea 17.1): el acuerdo con un cliente. Los servicios
 * recurrentes (17.2) y sus cobros (17.3) cuelgan de aquí.
 *
 * - Código CTR-0001 (consecutivo y prefijo de Preferencias), único por empresa.
 * - Cliente obligatorio; proyecto opcional (del mismo cliente).
 * - Estados: draft → active ↔ suspended → ended, o cancelled (con fecha y
 *   motivo). Activo o posterior exige fecha de inicio.
 * - Renovación automática ⇒ fecha de fin y meses de renovación.
 * - Valor total pactado (opcional) junto con su moneda.
 * MySQL no admite CHECK sobre columnas con FK en CASCADE: la moneda es RESTRICT.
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

    await queryInterface.createTable('contracts', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: fk('companies', { nullable: false }),
      code: { type: Sequelize.STRING(20), allowNull: false },
      client_id: fk('clients', { nullable: false }),
      project_id: fk('projects'),
      owner_user_id: fk('users', { onDelete: 'SET NULL' }),
      title: { type: Sequelize.STRING(200), allowNull: false },
      type: { type: Sequelize.ENUM('development', 'maintenance', 'support', 'subscription', 'hosting', 'other'), allowNull: false },
      status: { type: Sequelize.ENUM('draft', 'active', 'suspended', 'ended', 'cancelled'), allowNull: false, defaultValue: 'draft' },
      signed_on: { type: Sequelize.DATEONLY, allowNull: true },
      start_date: { type: Sequelize.DATEONLY, allowNull: true },
      end_date: { type: Sequelize.DATEONLY, allowNull: true },
      auto_renew: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      renewal_months: { type: Sequelize.SMALLINT.UNSIGNED, allowNull: true },
      notice_days: { type: Sequelize.SMALLINT.UNSIGNED, allowNull: true },
      contract_value: { type: Sequelize.DECIMAL(18, 2), allowNull: true },
      currency_code: {
        type: Sequelize.CHAR(3),
        allowNull: true,
        references: { model: 'currencies', key: 'code' },
        onUpdate: 'RESTRICT',
        onDelete: 'RESTRICT',
      },
      terms: { type: Sequelize.TEXT, allowNull: true },
      notes: { type: Sequelize.STRING(1000), allowNull: true },
      ended_on: { type: Sequelize.DATEONLY, allowNull: true },
      cancelled_on: { type: Sequelize.DATEONLY, allowNull: true },
      cancellation_reason: { type: Sequelize.STRING(500), allowNull: true },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
    });

    try {
      await queryInterface.addConstraint('contracts', { fields: ['company_id', 'code'], type: 'unique', name: 'contracts_company_code_unique' });
      await queryInterface.addIndex('contracts', ['company_id', 'status', 'end_date'], { name: 'contracts_status_end_idx' });
      await queryInterface.addIndex('contracts', ['company_id', 'client_id'], { name: 'contracts_client_idx' });
      await queryInterface.addIndex('contracts', ['company_id', 'project_id'], { name: 'contracts_project_idx' });
      const checks = {
        contracts_value_currency: '(contract_value IS NULL) = (currency_code IS NULL) AND (contract_value IS NULL OR contract_value >= 0)',
        contracts_dates: 'end_date IS NULL OR start_date IS NULL OR end_date >= start_date',
        contracts_started: "status = 'draft' OR status = 'cancelled' OR start_date IS NOT NULL",
        contracts_ended: "(status = 'ended') = (ended_on IS NOT NULL)",
        contracts_cancelled: "(status = 'cancelled') = (cancelled_on IS NOT NULL) AND (status = 'cancelled') = (cancellation_reason IS NOT NULL)",
        contracts_auto_renew: 'auto_renew = 0 OR (end_date IS NOT NULL AND renewal_months IS NOT NULL)',
        contracts_renewal_months: 'renewal_months IS NULL OR renewal_months BETWEEN 1 AND 60',
        contracts_notice_days: 'notice_days IS NULL OR notice_days <= 365',
      };
      for (const [name, condition] of Object.entries(checks)) {
        await queryInterface.sequelize.query(`ALTER TABLE contracts ADD CONSTRAINT ${name} CHECK (${condition})`);
      }
    } catch (error) {
      await queryInterface.dropTable('contracts');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('contracts');
  },
};
