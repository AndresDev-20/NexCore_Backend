'use strict';

/**
 * Instalaciones y tenants (Fase 23, tarea 23.2).
 *
 * - `product_installations`: cada despliegue de un producto (una URL). Su id es
 *   el NEXCORE_INSTALLATION_ID. El secreto se guarda dos veces, nunca en claro:
 *   `secret_hash` (SHA-256, para autenticar) y `secret_ciphertext` (AES-256-GCM
 *   con LICENSE_SECRETS_KEY, para firmar los webhooks de 23.4). `secret_hint`
 *   = últimos 4 caracteres, para reconocerlo.
 *   Estados: active → revoked (final, con fecha y motivo). Guarda el último
 *   heartbeat (versión, ambiente, arranque) y el manifiesto que envió.
 * - `product_tenants`: cuentas de clientes dentro de una instalación
 *   (`tenant_ref`; en single-tenant solo `default`), su cliente en NexCore
 *   (vacío hasta asignarlo) y el último uso reportado (solo conteos).
 * MySQL no admite CHECK sobre columnas con FK en CASCADE / SET NULL: las FK
 * usadas en CHECK son RESTRICT.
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
    const timestamps = {
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
    };

    await queryInterface.createTable('product_installations', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: fk('companies', { nullable: false }),
      product_id: fk('products', { nullable: false }),
      name: { type: Sequelize.STRING(120), allowNull: false },
      base_url: { type: Sequelize.STRING(300), allowNull: false },
      tenancy: { type: Sequelize.ENUM('single', 'multi'), allowNull: false },
      environment: { type: Sequelize.ENUM('production', 'staging', 'development'), allowNull: false },
      server_id: fk('servers', { onDelete: 'SET NULL' }),
      // RESTRICT también al actualizar: la columna se usa en un CHECK.
      client_id: { ...fk('clients'), onUpdate: 'RESTRICT' },
      status: { type: Sequelize.ENUM('active', 'revoked'), allowNull: false, defaultValue: 'active' },
      secret_hash: { type: Sequelize.CHAR(64), allowNull: false },
      secret_ciphertext: { type: Sequelize.STRING(200), allowNull: false },
      secret_hint: { type: Sequelize.CHAR(4), allowNull: false },
      secret_rotated_at: { type: Sequelize.DATE(3), allowNull: false },
      manifest_id: fk('product_manifests', { onDelete: 'SET NULL' }),
      last_seen_at: { type: Sequelize.DATE(3), allowNull: true },
      last_heartbeat_at: { type: Sequelize.DATE(3), allowNull: true },
      reported_version: { type: Sequelize.STRING(40), allowNull: true },
      reported_environment: { type: Sequelize.ENUM('production', 'staging', 'development'), allowNull: true },
      started_at: { type: Sequelize.DATE(3), allowNull: true },
      revoked_at: { type: Sequelize.DATE(3), allowNull: true },
      revoked_reason: { type: Sequelize.STRING(500), allowNull: true },
      notes: { type: Sequelize.STRING(1000), allowNull: true },
      ...timestamps,
    });

    try {
      await queryInterface.addConstraint('product_installations', { fields: ['product_id', 'name'], type: 'unique', name: 'product_installations_product_name_unique' });
      await queryInterface.addIndex('product_installations', ['company_id', 'product_id', 'status'], { name: 'product_installations_product_idx' });
      await queryInterface.addIndex('product_installations', ['company_id', 'client_id'], { name: 'product_installations_client_idx' });
      const checks = {
        product_installations_revoked: "(status = 'revoked') = (revoked_at IS NOT NULL) AND (status = 'revoked') = (revoked_reason IS NOT NULL)",
        product_installations_client_single: "client_id IS NULL OR tenancy = 'single'",
      };
      for (const [name, condition] of Object.entries(checks)) {
        await queryInterface.sequelize.query(`ALTER TABLE product_installations ADD CONSTRAINT ${name} CHECK (${condition})`);
      }

      await queryInterface.createTable('product_tenants', {
        id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
        company_id: fk('companies', { nullable: false }),
        installation_id: fk('product_installations', { nullable: false }),
        tenant_ref: { type: Sequelize.STRING(100), allowNull: false },
        client_id: fk('clients'),
        first_seen_at: { type: Sequelize.DATE(3), allowNull: true },
        last_seen_at: { type: Sequelize.DATE(3), allowNull: true },
        usage: { type: Sequelize.JSON, allowNull: true },
        usage_reported_at: { type: Sequelize.DATE(3), allowNull: true },
        ...timestamps,
      });
      await queryInterface.addConstraint('product_tenants', { fields: ['installation_id', 'tenant_ref'], type: 'unique', name: 'product_tenants_installation_ref_unique' });
      await queryInterface.addIndex('product_tenants', ['company_id', 'client_id'], { name: 'product_tenants_client_idx' });
    } catch (error) {
      await queryInterface.sequelize.query('DROP TABLE IF EXISTS product_tenants');
      await queryInterface.sequelize.query('DROP TABLE IF EXISTS product_installations');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('product_tenants');
    await queryInterface.dropTable('product_installations');
  },
};
