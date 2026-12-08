'use strict';

/**
 * Pagos y su aplicación (Fase 13, tarea 13.4).
 *
 * payments: dinero que ENTRA (incoming, de un cliente) o SALE (outgoing, a un
 * proveedor) de una cuenta financiera, en la moneda de la cuenta.
 * - draft → confirmed (código RC-0001 / CE-0001 y tasa a la moneda base del
 *   día del pago), o void.
 * - Anular NO borra ni reescribe: el pago queda `void` y se crea un
 *   movimiento compensatorio (kind = 'reversal', dirección contraria, mismo
 *   monto) con la fecha de la anulación. Así el saldo de una fecha pasada
 *   sigue siendo el que fue.
 * - amount_allocated: lo aplicado con dinero a documentos; el resto
 *   (amount - amount_allocated) es SALDO A FAVOR (anticipo).
 *
 * payment_allocations: cómo se reparte un pago entre documentos.
 * - amount: en la moneda del DOCUMENTO (es lo que baja su saldo).
 * - exchange_rate: moneda del documento → moneda del pago (1 si son iguales).
 * - amount_payment: lo que consume del pago (amount × tasa). Una RETENCIÓN
 *   salda el documento sin dinero: amount_payment = 0.
 *
 * La base impide aplicar más que el saldo del documento (CHECK de
 * receivables/payables) y más que el monto del pago (CHECK de payments).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    // checked: la columna aparece en un CHECK; MySQL exige que su FK no tenga
    // acciones referenciales (RESTRICT al actualizar y borrar; los UUID no cambian).
    const fk = (model, { nullable = false, onDelete = 'RESTRICT', checked = false } = {}) => ({
      type: Sequelize.UUID,
      allowNull: nullable,
      references: { model, key: 'id' },
      onUpdate: checked ? 'RESTRICT' : 'CASCADE',
      onDelete: checked ? 'RESTRICT' : onDelete,
    });
    const timestamps = {
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
    };

    await queryInterface.createTable('payments', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: fk('companies'),
      code: { type: Sequelize.STRING(20), allowNull: true },
      direction: { type: Sequelize.ENUM('incoming', 'outgoing'), allowNull: false },
      kind: { type: Sequelize.ENUM('payment', 'reversal'), allowNull: false, defaultValue: 'payment' },
      reverses_payment_id: fk('payments', { nullable: true, checked: true }),
      client_id: fk('clients', { nullable: true, checked: true }),
      vendor_id: fk('vendors', { nullable: true, checked: true }),
      financial_account_id: fk('financial_accounts'),
      currency_code: {
        type: Sequelize.CHAR(3),
        allowNull: false,
        references: { model: 'currencies', key: 'code' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      payment_date: { type: Sequelize.DATEONLY, allowNull: false },
      amount: { type: Sequelize.DECIMAL(18, 2), allowNull: false },
      amount_allocated: { type: Sequelize.DECIMAL(18, 2), allowNull: false, defaultValue: 0 },
      exchange_rate: { type: Sequelize.DECIMAL(18, 6), allowNull: true },
      amount_base: { type: Sequelize.DECIMAL(18, 2), allowNull: true },
      payment_method_id: fk('payment_methods', { nullable: true }),
      reference: { type: Sequelize.STRING(100), allowNull: true },
      notes: { type: Sequelize.STRING(1000), allowNull: true },
      status: { type: Sequelize.ENUM('draft', 'confirmed', 'void'), allowNull: false, defaultValue: 'draft' },
      created_by_user_id: fk('users', { nullable: true, onDelete: 'SET NULL' }),
      confirmed_at: { type: Sequelize.DATE, allowNull: true },
      confirmed_by_user_id: fk('users', { nullable: true, onDelete: 'SET NULL' }),
      voided_at: { type: Sequelize.DATE, allowNull: true },
      voided_by_user_id: fk('users', { nullable: true, onDelete: 'SET NULL' }),
      void_reason: { type: Sequelize.STRING(500), allowNull: true },
      ...timestamps,
    });

    try {
      await queryInterface.addConstraint('payments', { fields: ['company_id', 'code'], type: 'unique', name: 'payments_company_code_unique' });
      // Un pago se compensa una sola vez.
      await queryInterface.addConstraint('payments', { fields: ['reverses_payment_id'], type: 'unique', name: 'payments_reverses_unique' });
      await queryInterface.addIndex('payments', ['company_id', 'financial_account_id', 'payment_date'], { name: 'payments_account_date_idx' });
      await queryInterface.addIndex('payments', ['company_id', 'status', 'payment_date'], { name: 'payments_status_date_idx' });
      await queryInterface.addIndex('payments', ['company_id', 'client_id'], { name: 'payments_client_idx' });
      await queryInterface.addIndex('payments', ['company_id', 'vendor_id'], { name: 'payments_vendor_idx' });

      const checks = {
        payments_amount_positive: 'amount > 0',
        payments_allocated_range: 'amount_allocated >= 0 AND amount_allocated <= amount',
        // Un solo tercero. Un pago entra de un cliente o sale a un proveedor; la
        // compensación va en dirección contraria y conserva el tercero original.
        payments_party: "(client_id IS NULL) <> (vendor_id IS NULL) AND (kind = 'reversal' OR (direction = 'incoming') = (client_id IS NOT NULL))",
        payments_reversal_link: "(kind = 'reversal') = (reverses_payment_id IS NOT NULL)",
        payments_reversal_shape: "kind <> 'reversal' OR (status = 'confirmed' AND code IS NULL AND amount_allocated = 0)",
        payments_code: "kind = 'reversal' OR (status = 'draft') = (code IS NULL)",
        payments_rate: "(status = 'draft') = (exchange_rate IS NULL) AND (status = 'draft') = (amount_base IS NULL)",
        payments_void_reason: "(status = 'void') = (void_reason IS NOT NULL)",
      };
      for (const [name, condition] of Object.entries(checks)) {
        await queryInterface.sequelize.query(`ALTER TABLE payments ADD CONSTRAINT ${name} CHECK (${condition})`);
      }

      await queryInterface.createTable('payment_allocations', {
        id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
        company_id: fk('companies'),
        payment_id: fk('payments'),
        receivable_id: fk('receivables', { nullable: true, checked: true }),
        payable_id: fk('payables', { nullable: true, checked: true }),
        kind: { type: Sequelize.ENUM('cash', 'withholding'), allowNull: false, defaultValue: 'cash' },
        withholding_type: { type: Sequelize.ENUM('income_tax', 'vat', 'ica', 'other'), allowNull: true },
        amount: { type: Sequelize.DECIMAL(18, 2), allowNull: false },
        exchange_rate: { type: Sequelize.DECIMAL(18, 6), allowNull: false, defaultValue: 1 },
        amount_payment: { type: Sequelize.DECIMAL(18, 2), allowNull: false },
        status: { type: Sequelize.ENUM('active', 'void'), allowNull: false, defaultValue: 'active' },
        ...timestamps,
      });
      await queryInterface.addIndex('payment_allocations', ['payment_id'], { name: 'payment_allocations_payment_idx' });
      await queryInterface.addIndex('payment_allocations', ['company_id', 'receivable_id'], { name: 'payment_allocations_receivable_idx' });
      await queryInterface.addIndex('payment_allocations', ['company_id', 'payable_id'], { name: 'payment_allocations_payable_idx' });

      const allocationChecks = {
        payment_allocations_one_document: '(receivable_id IS NULL) <> (payable_id IS NULL)',
        payment_allocations_amount_positive: 'amount > 0 AND exchange_rate > 0',
        // Con dinero consume el pago; la retención no.
        payment_allocations_kind: "(kind = 'cash' AND amount_payment > 0 AND withholding_type IS NULL) OR (kind = 'withholding' AND amount_payment = 0 AND withholding_type IS NOT NULL)",
      };
      for (const [name, condition] of Object.entries(allocationChecks)) {
        await queryInterface.sequelize.query(`ALTER TABLE payment_allocations ADD CONSTRAINT ${name} CHECK (${condition})`);
      }
    } catch (error) {
      // Los cambios de estructura en MySQL no son transaccionales: no dejar tablas a medias.
      await queryInterface.dropTable('payment_allocations').catch(() => {});
      await queryInterface.dropTable('payments');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('payment_allocations');
    await queryInterface.dropTable('payments');
  },
};
