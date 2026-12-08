'use strict';

/**
 * Oportunidades comerciales (Fase 9, tarea 9.3): el embudo de ventas.
 *
 * Etapas: new → contacted → proposal (propuesta o cotización) → negotiation
 * → won | lost. La base garantiza la coherencia del cierre:
 * - closed_at existe solo si la etapa es won o lost;
 * - una oportunidad ganada tiene valor; una perdida tiene motivo.
 * El valor estimado es DECIMAL(18,2) en la moneda indicada (nunca FLOAT).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('opportunities', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'companies', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      client_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'clients', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      title: { type: Sequelize.STRING(160), allowNull: false },
      description: { type: Sequelize.STRING(1000), allowNull: true },
      stage: {
        type: Sequelize.ENUM('new', 'contacted', 'proposal', 'negotiation', 'won', 'lost'),
        allowNull: false,
        defaultValue: 'new',
      },
      estimated_amount: { type: Sequelize.DECIMAL(18, 2), allowNull: true },
      currency_code: {
        type: Sequelize.CHAR(3),
        allowNull: false,
        references: { model: 'currencies', key: 'code' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      probability: { type: Sequelize.TINYINT.UNSIGNED, allowNull: false },
      expected_close_date: { type: Sequelize.DATEONLY, allowNull: true },
      closed_at: { type: Sequelize.DATEONLY, allowNull: true },
      lost_reason: { type: Sequelize.STRING(500), allowNull: true },
      owner_user_id: {
        type: Sequelize.UUID,
        allowNull: true,
        references: { model: 'users', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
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
      await queryInterface.addIndex('opportunities', ['company_id', 'stage'], { name: 'opportunities_company_stage_idx' });
      await queryInterface.addIndex('opportunities', ['company_id', 'client_id'], { name: 'opportunities_company_client_idx' });
      await queryInterface.addIndex('opportunities', ['company_id', 'owner_user_id'], { name: 'opportunities_company_owner_idx' });
      await queryInterface.addIndex('opportunities', ['company_id', 'expected_close_date'], {
        name: 'opportunities_company_expected_close_idx',
      });
      const checks = {
        opportunities_probability_range: 'probability BETWEEN 0 AND 100',
        opportunities_amount_non_negative: 'estimated_amount IS NULL OR estimated_amount >= 0',
        opportunities_closed_matches_stage: "(stage IN ('won', 'lost')) = (closed_at IS NOT NULL)",
        opportunities_won_has_amount: "stage <> 'won' OR estimated_amount IS NOT NULL",
        opportunities_lost_has_reason: "stage <> 'lost' OR lost_reason IS NOT NULL",
      };
      for (const [name, condition] of Object.entries(checks)) {
        await queryInterface.sequelize.query(`ALTER TABLE opportunities ADD CONSTRAINT ${name} CHECK (${condition})`);
      }
    } catch (error) {
      // Los cambios de estructura en MySQL no son transaccionales: no dejar la tabla a medias.
      await queryInterface.dropTable('opportunities');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('opportunities');
  },
};
