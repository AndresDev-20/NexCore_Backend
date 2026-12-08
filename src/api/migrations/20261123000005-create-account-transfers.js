'use strict';

/**
 * Traslados entre cuentas financieras (Fase 13, tarea 13.5): por ejemplo, de
 * banco a caja o de la billetera en dólares al banco en pesos. Mueven dinero
 * propio: no son ingreso ni gasto.
 *
 * - amount_from sale de la cuenta origen (en su moneda) y amount_to entra a la
 *   destino (en la suya). Misma moneda ⇒ montos iguales y tasa 1. Distinta ⇒
 *   se guardan ambos montos y la tasa implícita (destino ÷ origen).
 * - Se registran confirmados (código TR-0001). Anular NO borra: el traslado
 *   queda `void` y se crea un movimiento compensatorio (kind = 'reversal',
 *   cuentas invertidas, mismos montos) con la fecha de la anulación.
 * - Las FK usadas en los CHECK son RESTRICT (exigencia de MySQL).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const fk = (model, { nullable = false, checked = false, onDelete = 'RESTRICT' } = {}) => ({
      type: Sequelize.UUID,
      allowNull: nullable,
      references: { model, key: 'id' },
      onUpdate: checked ? 'RESTRICT' : 'CASCADE',
      onDelete: checked ? 'RESTRICT' : onDelete,
    });

    await queryInterface.createTable('account_transfers', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: fk('companies'),
      code: { type: Sequelize.STRING(20), allowNull: true },
      kind: { type: Sequelize.ENUM('transfer', 'reversal'), allowNull: false, defaultValue: 'transfer' },
      reverses_transfer_id: fk('account_transfers', { nullable: true, checked: true }),
      from_account_id: fk('financial_accounts', { checked: true }),
      to_account_id: fk('financial_accounts', { checked: true }),
      transfer_date: { type: Sequelize.DATEONLY, allowNull: false },
      amount_from: { type: Sequelize.DECIMAL(18, 2), allowNull: false },
      amount_to: { type: Sequelize.DECIMAL(18, 2), allowNull: false },
      exchange_rate: { type: Sequelize.DECIMAL(18, 6), allowNull: false, defaultValue: 1 },
      reference: { type: Sequelize.STRING(100), allowNull: true },
      notes: { type: Sequelize.STRING(1000), allowNull: true },
      status: { type: Sequelize.ENUM('confirmed', 'void'), allowNull: false, defaultValue: 'confirmed' },
      created_by_user_id: fk('users', { nullable: true, onDelete: 'SET NULL' }),
      voided_at: { type: Sequelize.DATE, allowNull: true },
      voided_by_user_id: fk('users', { nullable: true, onDelete: 'SET NULL' }),
      void_reason: { type: Sequelize.STRING(500), allowNull: true },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
    });

    try {
      await queryInterface.addConstraint('account_transfers', { fields: ['company_id', 'code'], type: 'unique', name: 'account_transfers_company_code_unique' });
      await queryInterface.addConstraint('account_transfers', { fields: ['reverses_transfer_id'], type: 'unique', name: 'account_transfers_reverses_unique' });
      await queryInterface.addIndex('account_transfers', ['company_id', 'from_account_id', 'transfer_date'], { name: 'account_transfers_from_idx' });
      await queryInterface.addIndex('account_transfers', ['company_id', 'to_account_id', 'transfer_date'], { name: 'account_transfers_to_idx' });

      const checks = {
        account_transfers_distinct_accounts: 'from_account_id <> to_account_id',
        account_transfers_amounts_positive: 'amount_from > 0 AND amount_to > 0 AND exchange_rate > 0',
        account_transfers_reversal_link: "(kind = 'reversal') = (reverses_transfer_id IS NOT NULL)",
        // El traslado tiene código; la compensación no y siempre está confirmada.
        account_transfers_code: "(kind = 'transfer') = (code IS NOT NULL) AND (kind = 'transfer' OR status = 'confirmed')",
        account_transfers_void_reason: "(status = 'void') = (void_reason IS NOT NULL)",
      };
      for (const [name, condition] of Object.entries(checks)) {
        await queryInterface.sequelize.query(`ALTER TABLE account_transfers ADD CONSTRAINT ${name} CHECK (${condition})`);
      }
    } catch (error) {
      await queryInterface.dropTable('account_transfers');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('account_transfers');
  },
};
