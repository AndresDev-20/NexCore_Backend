'use strict';

/**
 * Cuentas por cobrar (Fase 13, tarea 13.2): lo que los clientes le deben a
 * Nexoon. Es un control gerencial: la factura oficial la emite el software de
 * facturación electrónica (aquí se guarda su número como referencia).
 *
 * Ciclo: draft → issued → partially_paid → paid, o void (anulada).
 * - El código (CXC-0001) y la tasa de cambio se asignan al EMITIR; un
 *   borrador no consume número.
 * - Emitida, los importes no cambian (se anula y se crea otra).
 * - total = subtotal + tax_amount y 0 <= amount_paid <= total (la base lo
 *   garantiza). amount_paid lo actualizan los pagos (tarea 13.4).
 * - total_base: total en la moneda base con la tasa guardada al emitir.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('receivables', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'companies', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      code: { type: Sequelize.STRING(20), allowNull: true },
      client_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'clients', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      project_id: {
        type: Sequelize.UUID,
        allowNull: true,
        references: { model: 'projects', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      category_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'categories', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      concept: { type: Sequelize.STRING(200), allowNull: false },
      notes: { type: Sequelize.STRING(1000), allowNull: true },
      external_invoice_number: { type: Sequelize.STRING(60), allowNull: true },
      issue_date: { type: Sequelize.DATEONLY, allowNull: false },
      due_date: { type: Sequelize.DATEONLY, allowNull: false },
      currency_code: {
        type: Sequelize.CHAR(3),
        allowNull: false,
        references: { model: 'currencies', key: 'code' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      subtotal: { type: Sequelize.DECIMAL(18, 2), allowNull: false },
      tax_amount: { type: Sequelize.DECIMAL(18, 2), allowNull: false, defaultValue: 0 },
      total: { type: Sequelize.DECIMAL(18, 2), allowNull: false },
      amount_paid: { type: Sequelize.DECIMAL(18, 2), allowNull: false, defaultValue: 0 },
      exchange_rate: { type: Sequelize.DECIMAL(18, 6), allowNull: true },
      total_base: { type: Sequelize.DECIMAL(18, 2), allowNull: true },
      status: {
        type: Sequelize.ENUM('draft', 'issued', 'partially_paid', 'paid', 'void'),
        allowNull: false,
        defaultValue: 'draft',
      },
      issued_at: { type: Sequelize.DATE, allowNull: true },
      issued_by_user_id: {
        type: Sequelize.UUID,
        allowNull: true,
        references: { model: 'users', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
      voided_at: { type: Sequelize.DATE, allowNull: true },
      voided_by_user_id: {
        type: Sequelize.UUID,
        allowNull: true,
        references: { model: 'users', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
      void_reason: { type: Sequelize.STRING(500), allowNull: true },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
    });

    try {
      await queryInterface.addConstraint('receivables', {
        fields: ['company_id', 'code'],
        type: 'unique',
        name: 'receivables_company_code_unique',
      });
      await queryInterface.addIndex('receivables', ['company_id', 'status', 'due_date'], { name: 'receivables_status_due_idx' });
      await queryInterface.addIndex('receivables', ['company_id', 'client_id'], { name: 'receivables_client_idx' });
      await queryInterface.addIndex('receivables', ['company_id', 'project_id'], { name: 'receivables_project_idx' });
      await queryInterface.addIndex('receivables', ['company_id', 'issue_date'], { name: 'receivables_issue_date_idx' });

      const checks = {
        receivables_amounts_non_negative: 'subtotal >= 0 AND tax_amount >= 0',
        receivables_total_positive: 'total > 0',
        receivables_total_matches: 'total = subtotal + tax_amount',
        receivables_paid_range: 'amount_paid >= 0 AND amount_paid <= total',
        receivables_due_after_issue: 'due_date >= issue_date',
        // Emitida (o posterior): tiene código, tasa y total en moneda base. Borrador: no.
        receivables_issued_data: "(status = 'draft') = (code IS NULL) AND (status = 'draft') = (exchange_rate IS NULL) AND (status = 'draft') = (total_base IS NULL)",
        receivables_void_reason: "(status = 'void') = (void_reason IS NOT NULL)",
        receivables_paid_status: "status <> 'paid' OR amount_paid = total",
      };
      for (const [name, condition] of Object.entries(checks)) {
        await queryInterface.sequelize.query(`ALTER TABLE receivables ADD CONSTRAINT ${name} CHECK (${condition})`);
      }
    } catch (error) {
      // Los cambios de estructura en MySQL no son transaccionales: no dejar la tabla a medias.
      await queryInterface.dropTable('receivables');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('receivables');
  },
};
