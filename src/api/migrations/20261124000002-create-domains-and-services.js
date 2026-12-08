'use strict';

/**
 * Dominios y servicios de infraestructura (Fase 15, tarea 15.2).
 *
 * domains: nexoon.co, el dominio de un cliente, etc. Registrador (proveedor),
 * proyecto o cliente, servidor al que apunta, fechas, precio contratado
 * (junto con moneda y periodicidad, o ninguno) y estado. "Vencido" se calcula
 * (activo con vencimiento pasado). Transferido o cancelado ⇔ con fecha de fin.
 *
 * infrastructure_services: certificados SSL, bases de datos gestionadas,
 * almacenamiento, backups, APIs, correo, SaaS… con su proveedor, el servidor,
 * dominio o proyecto relacionado, precio, renovación y estado.
 *
 * Nunca se guardan credenciales: solo dónde están (`credentials_location`).
 * Las FK usadas en CHECK (moneda) son RESTRICT (exigencia de MySQL).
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
    const currency = {
      type: Sequelize.CHAR(3),
      allowNull: true,
      references: { model: 'currencies', key: 'code' },
      onUpdate: 'RESTRICT',
      onDelete: 'RESTRICT',
    };
    const billingCycle = { type: Sequelize.ENUM('monthly', 'quarterly', 'semiannual', 'annual', 'other'), allowNull: true };
    const timestamps = {
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
    };
    const priceTogether = '(contract_price IS NULL) = (currency_code IS NULL) AND (contract_price IS NULL) = (billing_cycle IS NULL) AND (contract_price IS NULL OR contract_price >= 0)';

    await queryInterface.createTable('domains', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: fk('companies', { nullable: false }),
      name: { type: Sequelize.STRING(253), allowNull: false },
      registrar_vendor_id: fk('vendors'),
      project_id: fk('projects'),
      client_id: fk('clients'),
      server_id: fk('servers'),
      dns_provider: { type: Sequelize.STRING(100), allowNull: true },
      registered_on: { type: Sequelize.DATEONLY, allowNull: true },
      expires_on: { type: Sequelize.DATEONLY, allowNull: true },
      auto_renew: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      contract_price: { type: Sequelize.DECIMAL(18, 2), allowNull: true },
      currency_code: currency,
      billing_cycle: billingCycle,
      status: { type: Sequelize.ENUM('active', 'transferred', 'cancelled'), allowNull: false, defaultValue: 'active' },
      ended_on: { type: Sequelize.DATEONLY, allowNull: true },
      credentials_location: { type: Sequelize.STRING(255), allowNull: true },
      notes: { type: Sequelize.STRING(1000), allowNull: true },
      ...timestamps,
    });

    try {
      await queryInterface.addConstraint('domains', { fields: ['company_id', 'name'], type: 'unique', name: 'domains_company_name_unique' });
      await queryInterface.addIndex('domains', ['company_id', 'status', 'expires_on'], { name: 'domains_expires_idx' });
      await queryInterface.addIndex('domains', ['company_id', 'project_id'], { name: 'domains_project_idx' });
      const domainChecks = {
        domains_price_together: priceTogether,
        domains_dates: 'expires_on IS NULL OR registered_on IS NULL OR expires_on >= registered_on',
        domains_ended: "(status IN ('transferred', 'cancelled')) = (ended_on IS NOT NULL)",
      };
      for (const [name, condition] of Object.entries(domainChecks)) {
        await queryInterface.sequelize.query(`ALTER TABLE domains ADD CONSTRAINT ${name} CHECK (${condition})`);
      }

      await queryInterface.createTable('infrastructure_services', {
        id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
        company_id: fk('companies', { nullable: false }),
        name: { type: Sequelize.STRING(120), allowNull: false },
        type: {
          type: Sequelize.ENUM('ssl_certificate', 'database', 'storage', 'backup', 'api', 'email', 'saas', 'hosting', 'monitoring', 'other'),
          allowNull: false,
        },
        vendor_id: fk('vendors'),
        server_id: fk('servers'),
        domain_id: fk('domains'),
        project_id: fk('projects'),
        plan_name: { type: Sequelize.STRING(100), allowNull: true },
        started_on: { type: Sequelize.DATEONLY, allowNull: true },
        renews_on: { type: Sequelize.DATEONLY, allowNull: true },
        auto_renew: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
        contract_price: { type: Sequelize.DECIMAL(18, 2), allowNull: true },
        currency_code: currency,
        billing_cycle: billingCycle,
        status: { type: Sequelize.ENUM('active', 'suspended', 'cancelled'), allowNull: false, defaultValue: 'active' },
        cancelled_on: { type: Sequelize.DATEONLY, allowNull: true },
        credentials_location: { type: Sequelize.STRING(255), allowNull: true },
        notes: { type: Sequelize.STRING(1000), allowNull: true },
        ...timestamps,
      });
      await queryInterface.addIndex('infrastructure_services', ['company_id', 'status', 'renews_on'], { name: 'infra_services_renews_idx' });
      await queryInterface.addIndex('infrastructure_services', ['company_id', 'type'], { name: 'infra_services_type_idx' });
      await queryInterface.addIndex('infrastructure_services', ['company_id', 'project_id'], { name: 'infra_services_project_idx' });
      const serviceChecks = {
        infra_services_price_together: priceTogether,
        infra_services_dates: 'renews_on IS NULL OR started_on IS NULL OR renews_on >= started_on',
        infra_services_cancelled: "(status = 'cancelled') = (cancelled_on IS NOT NULL)",
      };
      for (const [name, condition] of Object.entries(serviceChecks)) {
        await queryInterface.sequelize.query(`ALTER TABLE infrastructure_services ADD CONSTRAINT ${name} CHECK (${condition})`);
      }
    } catch (error) {
      await queryInterface.dropTable('infrastructure_services').catch(() => {});
      await queryInterface.dropTable('domains');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('infrastructure_services');
    await queryInterface.dropTable('domains');
  },
};
