'use strict';

/**
 * Servidores y su prorrateo entre proyectos (Fase 15, tarea 15.1).
 *
 * servers: VPS, dedicados, hosting y nube de Nexoon.
 * - Nunca se guardan contraseñas, llaves SSH ni tokens: solo `credentials_location`
 *   (dónde están, p. ej. "Gestor de contraseñas → VPS-1").
 * - Precio contratado, moneda y periodicidad van juntos o ninguno (solo los ve
 *   infrastructure.financial).
 * - No se borran: se cancelan (con su fecha) y conservan su historia.
 *
 * server_projects: qué porcentaje del servidor corresponde a cada proyecto,
 * con vigencia [valid_from, valid_to] (valid_to NULL = vigente). Lo que no se
 * asigna es costo general de Nexoon. El servicio garantiza que la suma no pase
 * de 100 % en ninguna fecha y que un proyecto no se repita en un mismo período.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const fk = (model, { nullable = false, onDelete = 'RESTRICT' } = {}) => ({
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

    await queryInterface.createTable('servers', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: fk('companies'),
      name: { type: Sequelize.STRING(100), allowNull: false },
      vendor_id: fk('vendors', { nullable: true }),
      kind: { type: Sequelize.ENUM('vps', 'dedicated', 'shared_hosting', 'cloud', 'other'), allowNull: false },
      status: { type: Sequelize.ENUM('active', 'suspended', 'cancelled'), allowNull: false, defaultValue: 'active' },
      ip_address: { type: Sequelize.STRING(45), allowNull: true },
      hostname: { type: Sequelize.STRING(253), allowNull: true },
      operating_system: { type: Sequelize.STRING(100), allowNull: true },
      region: { type: Sequelize.STRING(100), allowNull: true },
      plan_name: { type: Sequelize.STRING(100), allowNull: true },
      cpu_cores: { type: Sequelize.SMALLINT.UNSIGNED, allowNull: true },
      ram_gb: { type: Sequelize.DECIMAL(8, 2), allowNull: true },
      storage_gb: { type: Sequelize.DECIMAL(10, 2), allowNull: true },
      bandwidth_tb: { type: Sequelize.DECIMAL(8, 2), allowNull: true },
      contract_price: { type: Sequelize.DECIMAL(18, 2), allowNull: true },
      // Aparece en un CHECK: MySQL exige que su FK no tenga acciones referenciales.
      currency_code: {
        type: Sequelize.CHAR(3),
        allowNull: true,
        references: { model: 'currencies', key: 'code' },
        onUpdate: 'RESTRICT',
        onDelete: 'RESTRICT',
      },
      billing_cycle: { type: Sequelize.ENUM('monthly', 'quarterly', 'semiannual', 'annual', 'other'), allowNull: true },
      contracted_on: { type: Sequelize.DATEONLY, allowNull: true },
      renews_on: { type: Sequelize.DATEONLY, allowNull: true },
      auto_renew: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      credentials_location: { type: Sequelize.STRING(255), allowNull: true },
      notes: { type: Sequelize.STRING(1000), allowNull: true },
      cancelled_on: { type: Sequelize.DATEONLY, allowNull: true },
      ...timestamps,
    });

    try {
      await queryInterface.addConstraint('servers', { fields: ['company_id', 'name'], type: 'unique', name: 'servers_company_name_unique' });
      await queryInterface.addIndex('servers', ['company_id', 'status'], { name: 'servers_status_idx' });
      await queryInterface.addIndex('servers', ['company_id', 'renews_on'], { name: 'servers_renews_idx' });
      const checks = {
        servers_price_together: '(contract_price IS NULL) = (currency_code IS NULL) AND (contract_price IS NULL) = (billing_cycle IS NULL)',
        servers_price_positive: 'contract_price IS NULL OR contract_price >= 0',
        servers_resources_positive: '(cpu_cores IS NULL OR cpu_cores > 0) AND (ram_gb IS NULL OR ram_gb > 0) AND (storage_gb IS NULL OR storage_gb > 0) AND (bandwidth_tb IS NULL OR bandwidth_tb > 0)',
        servers_renews_after_contract: 'renews_on IS NULL OR contracted_on IS NULL OR renews_on >= contracted_on',
        servers_cancelled: "(status = 'cancelled') = (cancelled_on IS NOT NULL)",
      };
      for (const [name, condition] of Object.entries(checks)) {
        await queryInterface.sequelize.query(`ALTER TABLE servers ADD CONSTRAINT ${name} CHECK (${condition})`);
      }

      await queryInterface.createTable('server_projects', {
        id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
        company_id: fk('companies'),
        server_id: fk('servers'),
        project_id: fk('projects'),
        allocation_pct: { type: Sequelize.DECIMAL(5, 2), allowNull: false },
        valid_from: { type: Sequelize.DATEONLY, allowNull: false },
        valid_to: { type: Sequelize.DATEONLY, allowNull: true },
        created_by_user_id: fk('users', { nullable: true, onDelete: 'SET NULL' }),
        ...timestamps,
      });
      await queryInterface.addIndex('server_projects', ['company_id', 'server_id', 'valid_from'], { name: 'server_projects_server_idx' });
      await queryInterface.addIndex('server_projects', ['company_id', 'project_id', 'valid_from'], { name: 'server_projects_project_idx' });
      const allocationChecks = {
        server_projects_pct_range: 'allocation_pct > 0 AND allocation_pct <= 100',
        server_projects_dates: 'valid_to IS NULL OR valid_to >= valid_from',
      };
      for (const [name, condition] of Object.entries(allocationChecks)) {
        await queryInterface.sequelize.query(`ALTER TABLE server_projects ADD CONSTRAINT ${name} CHECK (${condition})`);
      }
    } catch (error) {
      // Los cambios de estructura en MySQL no son transaccionales: no dejar tablas a medias.
      await queryInterface.dropTable('server_projects').catch(() => {});
      await queryInterface.dropTable('servers');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('server_projects');
    await queryInterface.dropTable('servers');
  },
};
