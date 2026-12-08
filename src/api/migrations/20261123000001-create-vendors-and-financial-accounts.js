'use strict';

/**
 * Finanzas (Fase 13, tarea 13.1): proveedores y cuentas financieras.
 *
 * vendors: a quién le paga Nexoon (hosting, licencias, freelancers…). La
 * identificación no se repite en la empresa. No se borran: se archivan.
 *
 * financial_accounts: dónde está el dinero (bancos, caja, billeteras). Cada
 * cuenta maneja una sola moneda. Del número de cuenta solo se guardan los
 * últimos 4 dígitos (referencia), nunca el número completo. El saldo inicial
 * es DECIMAL(18,2) y puede ser negativo (sobregiro); el saldo actual se
 * calculará con los movimientos (pagos y traslados, tareas 13.4 y 13.5).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const companyFk = {
      type: Sequelize.UUID,
      allowNull: false,
      references: { model: 'companies', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'RESTRICT',
    };
    const timestamps = {
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
    };

    await queryInterface.createTable('vendors', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: companyFk,
      name: { type: Sequelize.STRING(180), allowNull: false },
      trade_name: { type: Sequelize.STRING(120), allowNull: true },
      tax_id_type: {
        type: Sequelize.ENUM('NIT', 'CC', 'CE', 'PASSPORT', 'FOREIGN_TAX_ID', 'OTHER'),
        allowNull: true,
      },
      tax_id: { type: Sequelize.STRING(40), allowNull: true },
      tax_id_dv: { type: Sequelize.CHAR(1), allowNull: true },
      country_code: { type: Sequelize.CHAR(2), allowNull: false, defaultValue: 'CO' },
      city: { type: Sequelize.STRING(100), allowNull: true },
      email: { type: Sequelize.STRING(160), allowNull: true },
      phone: { type: Sequelize.STRING(30), allowNull: true },
      website: { type: Sequelize.STRING(200), allowNull: true },
      default_category_id: {
        type: Sequelize.UUID,
        allowNull: true,
        references: { model: 'categories', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
      status: { type: Sequelize.ENUM('active', 'inactive'), allowNull: false, defaultValue: 'active' },
      notes: { type: Sequelize.STRING(1000), allowNull: true },
      archived_at: { type: Sequelize.DATE, allowNull: true },
      ...timestamps,
    });

    try {
      await queryInterface.addConstraint('vendors', {
        fields: ['company_id', 'tax_id_type', 'tax_id'],
        type: 'unique',
        name: 'vendors_company_tax_id_unique',
      });
      await queryInterface.addIndex('vendors', ['company_id', 'name'], { name: 'vendors_company_name_idx' });
      await queryInterface.addIndex('vendors', ['company_id', 'archived_at'], { name: 'vendors_company_archived_idx' });
      await queryInterface.sequelize.query(
        'ALTER TABLE vendors ADD CONSTRAINT vendors_tax_id_pair CHECK ((tax_id_type IS NULL) = (tax_id IS NULL))'
      );
      await queryInterface.sequelize.query(
        "ALTER TABLE vendors ADD CONSTRAINT vendors_tax_id_dv_only_nit CHECK (tax_id_dv IS NULL OR tax_id_type = 'NIT')"
      );

      await queryInterface.createTable('financial_accounts', {
        id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
        company_id: companyFk,
        name: { type: Sequelize.STRING(100), allowNull: false },
        type: {
          type: Sequelize.ENUM('bank', 'cash', 'digital_wallet', 'other'),
          allowNull: false,
        },
        currency_code: {
          type: Sequelize.CHAR(3),
          allowNull: false,
          references: { model: 'currencies', key: 'code' },
          onUpdate: 'CASCADE',
          onDelete: 'RESTRICT',
        },
        bank_name: { type: Sequelize.STRING(100), allowNull: true },
        // Solo los últimos 4 dígitos: nunca el número completo de la cuenta.
        account_last4: { type: Sequelize.CHAR(4), allowNull: true },
        opening_balance: { type: Sequelize.DECIMAL(18, 2), allowNull: false, defaultValue: 0 },
        opening_date: { type: Sequelize.DATEONLY, allowNull: false },
        is_active: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
        notes: { type: Sequelize.STRING(500), allowNull: true },
        ...timestamps,
      });
      await queryInterface.addConstraint('financial_accounts', {
        fields: ['company_id', 'name'],
        type: 'unique',
        name: 'financial_accounts_company_name_unique',
      });
      await queryInterface.sequelize.query(
        "ALTER TABLE financial_accounts ADD CONSTRAINT financial_accounts_last4_digits CHECK (account_last4 IS NULL OR account_last4 REGEXP '^[0-9]{4}$')"
      );
    } catch (error) {
      // Los cambios de estructura en MySQL no son transaccionales: no dejar tablas a medias.
      await queryInterface.dropTable('financial_accounts').catch(() => {});
      await queryInterface.dropTable('vendors');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('financial_accounts');
    await queryInterface.dropTable('vendors');
  },
};
