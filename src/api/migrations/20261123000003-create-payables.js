'use strict';

/**
 * Cuentas por pagar (Fase 13, tarea 13.3): lo que Nexoon le debe a sus
 * proveedores. Con `project_id` son los COSTOS DEL PROYECTO.
 *
 * Mismo ciclo y reglas que las cuentas por cobrar:
 * draft → issued → partially_paid → paid, o void (anulada).
 * - El código (CXP-0001) y la tasa de cambio se asignan al EMITIR.
 * - total = subtotal + tax_amount y 0 <= amount_paid <= total.
 * - external_invoice_number es el número de la factura del proveedor: la
 *   columna generada active_invoice_number y un índice único impiden
 *   registrar la misma factura dos veces para el mismo proveedor (una
 *   anulada no cuenta).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('payables', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'companies', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      code: { type: Sequelize.STRING(20), allowNull: true },
      vendor_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'vendors', key: 'id' },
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
      await queryInterface.addConstraint('payables', {
        fields: ['company_id', 'code'],
        type: 'unique',
        name: 'payables_company_code_unique',
      });
      await queryInterface.addIndex('payables', ['company_id', 'status', 'due_date'], { name: 'payables_status_due_idx' });
      await queryInterface.addIndex('payables', ['company_id', 'vendor_id'], { name: 'payables_vendor_idx' });
      await queryInterface.addIndex('payables', ['company_id', 'project_id'], { name: 'payables_project_idx' });
      await queryInterface.addIndex('payables', ['company_id', 'issue_date'], { name: 'payables_issue_date_idx' });

      // Una misma factura del proveedor no se registra dos veces (salvo que la anterior esté anulada).
      await queryInterface.sequelize.query(
        "ALTER TABLE payables ADD COLUMN active_invoice_number VARCHAR(60) AS (IF(status <> 'void', external_invoice_number, NULL)) STORED AFTER external_invoice_number"
      );
      await queryInterface.addConstraint('payables', {
        fields: ['company_id', 'vendor_id', 'active_invoice_number'],
        type: 'unique',
        name: 'payables_vendor_invoice_unique',
      });

      const checks = {
        payables_amounts_non_negative: 'subtotal >= 0 AND tax_amount >= 0',
        payables_total_positive: 'total > 0',
        payables_total_matches: 'total = subtotal + tax_amount',
        payables_paid_range: 'amount_paid >= 0 AND amount_paid <= total',
        payables_due_after_issue: 'due_date >= issue_date',
        // Emitida (o posterior): tiene código, tasa y total en moneda base. Borrador: no.
        payables_issued_data: "(status = 'draft') = (code IS NULL) AND (status = 'draft') = (exchange_rate IS NULL) AND (status = 'draft') = (total_base IS NULL)",
        payables_void_reason: "(status = 'void') = (void_reason IS NOT NULL)",
        payables_paid_status: "status <> 'paid' OR amount_paid = total",
      };
      for (const [name, condition] of Object.entries(checks)) {
        await queryInterface.sequelize.query(`ALTER TABLE payables ADD CONSTRAINT ${name} CHECK (${condition})`);
      }
    } catch (error) {
      // Los cambios de estructura en MySQL no son transaccionales: no dejar la tabla a medias.
      await queryInterface.dropTable('payables');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('payables');
  },
};
