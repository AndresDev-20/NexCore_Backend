'use strict';

/**
 * Clientes y prospectos (Fase 9).
 *
 * - Un prospecto es un cliente con status = 'prospect' (decisión Fase 0): así
 *   no se duplica la información cuando se convierte en cliente.
 * - became_client_at: fecha (calendario) en que pasó a ser cliente.
 * - No se borran: se archivan con archived_at (tendrán proyectos, contratos y
 *   movimientos financieros asociados).
 * - La identificación (tipo + número) no se repite dentro de la empresa.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('clients', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'companies', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      type: { type: Sequelize.ENUM('company', 'person'), allowNull: false },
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
      address: { type: Sequelize.STRING(200), allowNull: true },
      email: { type: Sequelize.STRING(160), allowNull: true },
      phone: { type: Sequelize.STRING(30), allowNull: true },
      website: { type: Sequelize.STRING(200), allowNull: true },
      status: {
        type: Sequelize.ENUM('prospect', 'client', 'inactive'),
        allowNull: false,
        defaultValue: 'prospect',
      },
      source: {
        type: Sequelize.ENUM('referral', 'website', 'social', 'whatsapp', 'event', 'outbound', 'other'),
        allowNull: true,
      },
      owner_user_id: {
        type: Sequelize.UUID,
        allowNull: true,
        references: { model: 'users', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
      became_client_at: { type: Sequelize.DATEONLY, allowNull: true },
      archived_at: { type: Sequelize.DATE, allowNull: true },
      notes: { type: Sequelize.STRING(1000), allowNull: true },
      created_at: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
      },
      updated_at: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
      },
    });

    try {
      // La misma identificación no se registra dos veces (varios NULL están permitidos).
      await queryInterface.addConstraint('clients', {
        fields: ['company_id', 'tax_id_type', 'tax_id'],
        type: 'unique',
        name: 'clients_company_tax_id_unique',
      });
      await queryInterface.addIndex('clients', ['company_id', 'status'], { name: 'clients_company_status_idx' });
      await queryInterface.addIndex('clients', ['company_id', 'name'], { name: 'clients_company_name_idx' });
      await queryInterface.addIndex('clients', ['company_id', 'owner_user_id'], { name: 'clients_company_owner_idx' });
      await queryInterface.addIndex('clients', ['company_id', 'archived_at'], { name: 'clients_company_archived_idx' });
      // Tipo y número de identificación van juntos; el dígito de verificación solo existe con NIT.
      await queryInterface.sequelize.query(
        'ALTER TABLE clients ADD CONSTRAINT clients_tax_id_pair CHECK ((tax_id_type IS NULL) = (tax_id IS NULL))'
      );
      await queryInterface.sequelize.query(
        "ALTER TABLE clients ADD CONSTRAINT clients_tax_id_dv_only_nit CHECK (tax_id_dv IS NULL OR tax_id_type = 'NIT')"
      );
    } catch (error) {
      // Los cambios de estructura en MySQL no son transaccionales: no dejar la tabla a medias.
      await queryInterface.dropTable('clients');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('clients');
  },
};
