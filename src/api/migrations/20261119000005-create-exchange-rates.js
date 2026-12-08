'use strict';

/**
 * Tasas de cambio: cuántas unidades de la moneda base (COP) vale 1 unidad de
 * `currency_code` a partir de `effective_date`.
 *
 *   USD → COP, 4012.500000, vigente desde 2026-11-19
 *
 * Los movimientos financieros guardarán su propia copia de la tasa usada, así
 * que corregir una tasa aquí no altera registros ya confirmados.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('exchange_rates', {
      id: {
        type: Sequelize.UUID,
        primaryKey: true,
        allowNull: false,
      },
      company_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'companies', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      currency_code: {
        type: Sequelize.CHAR(3),
        allowNull: false,
        references: { model: 'currencies', key: 'code' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      base_currency: {
        type: Sequelize.CHAR(3),
        allowNull: false,
        references: { model: 'currencies', key: 'code' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      rate: {
        type: Sequelize.DECIMAL(18, 6),
        allowNull: false,
      },
      effective_date: {
        type: Sequelize.DATEONLY,
        allowNull: false,
      },
      source: {
        type: Sequelize.ENUM('manual', 'api'),
        allowNull: false,
        defaultValue: 'manual',
      },
      notes: {
        type: Sequelize.STRING(255),
        allowNull: true,
      },
      created_by: {
        type: Sequelize.UUID,
        allowNull: true,
        references: { model: 'users', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
      updated_by: {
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

    // Una sola tasa por moneda y día; también sirve para buscar "la vigente a una fecha".
    await queryInterface.addConstraint('exchange_rates', {
      fields: ['company_id', 'currency_code', 'effective_date'],
      type: 'unique',
      name: 'exchange_rates_company_currency_date_unique',
    });
    await queryInterface.sequelize.query(
      'ALTER TABLE exchange_rates ADD CONSTRAINT exchange_rates_rate_positive CHECK (rate > 0)'
    );
  },

  async down(queryInterface) {
    await queryInterface.dropTable('exchange_rates');
  },
};
