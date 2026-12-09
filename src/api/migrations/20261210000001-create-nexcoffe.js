'use strict';

const { randomUUID } = require('node:crypto');

/**
 * NexCoffe: el cultivo de café del dueño (Fase 34).
 *
 * - `coffee_lots` (LOT-0001): lote sembrado, con árboles, variedad, fecha de
 *   siembra y meses hasta la primera cosecha (24 por defecto). La edad y la
 *   etapa se calculan, no se guardan.
 * - `coffee_investments` (CAF-0001): lo que se le invierte (abono, limpia,
 *   fumigación…), a un lote o a toda la finca (lot_id NULL), con producto y
 *   cantidad, y DE DÓNDE SALIÓ EL DINERO (funding_source). Solo las de
 *   funding_source = 'account' llevan cuenta: bajan su saldo y el flujo de caja
 *   de Nexoon, sin ser gasto del negocio. Confirmadas al registrarse; anular no
 *   borra: crea el compensatorio (kind 'reversal') con la fecha de la anulación.
 *   Importes DECIMAL con la tasa a la moneda base.
 * - `coffee_care_plans`: cada cuántas semanas o meses toca cada labor, por
 *   lote o para toda la finca.
 * - Permisos coffee.read, coffee.manage y coffee.invest: ningún rol base los
 *   trae (es la inversión personal del dueño); el superadministrador siempre.
 */
const ACTIVITY_TYPES = ['fertilizer', 'foliar', 'pest_control', 'weeding', 'planting', 'labor', 'supplies', 'transport', 'other'];
const UNITS = ['bag', 'kg', 'g', 'l', 'ml', 'workday', 'unit'];
const FUNDING_SOURCES = ['account', 'historic', 'loan', 'own', 'other'];
const PERMISSIONS = [
  { key: 'coffee.read', description: 'Ver NexCoffe: lotes, inversiones, plan de labores y su panel' },
  { key: 'coffee.manage', description: 'Crear y modificar lotes y el plan de labores de NexCoffe' },
  { key: 'coffee.invest', description: 'Registrar y anular inversiones de NexCoffe (puede usar cuentas de Nexoon)' },
];

module.exports = {
  async up(queryInterface, Sequelize) {
    const user = (allowNull = true) => ({ type: Sequelize.UUID, allowNull, references: { model: 'users', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'SET NULL' });
    const timestamps = {
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
    };

    await queryInterface.createTable('coffee_lots', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: { type: Sequelize.UUID, allowNull: false, references: { model: 'companies', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'RESTRICT' },
      code: { type: Sequelize.STRING(20), allowNull: false },
      name: { type: Sequelize.STRING(120), allowNull: false },
      location: { type: Sequelize.STRING(200), allowNull: true },
      area_hectares: { type: Sequelize.DECIMAL(10, 4), allowNull: true },
      variety: { type: Sequelize.STRING(80), allowNull: false },
      trees: { type: Sequelize.INTEGER.UNSIGNED, allowNull: false },
      planted_on: { type: Sequelize.DATEONLY, allowNull: false },
      first_harvest_months: { type: Sequelize.TINYINT.UNSIGNED, allowNull: false, defaultValue: 24 },
      status: { type: Sequelize.ENUM('active', 'renovating', 'retired'), allowNull: false, defaultValue: 'active' },
      notes: { type: Sequelize.STRING(1000), allowNull: true },
      created_by_user_id: user(),
      ...timestamps,
    });

    await queryInterface.createTable('coffee_investments', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: { type: Sequelize.UUID, allowNull: false, references: { model: 'companies', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'RESTRICT' },
      code: { type: Sequelize.STRING(20), allowNull: true },
      kind: { type: Sequelize.ENUM('investment', 'reversal'), allowNull: false, defaultValue: 'investment' },
      // RESTRICT (no CASCADE): MySQL no admite un CHECK sobre columnas con acción en cascada.
      reverses_investment_id: { type: Sequelize.UUID, allowNull: true, references: { model: 'coffee_investments', key: 'id' }, onUpdate: 'RESTRICT', onDelete: 'RESTRICT' },
      lot_id: { type: Sequelize.UUID, allowNull: true, references: { model: 'coffee_lots', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'RESTRICT' },
      activity_type: { type: Sequelize.ENUM(...ACTIVITY_TYPES), allowNull: false },
      investment_date: { type: Sequelize.DATEONLY, allowNull: false },
      description: { type: Sequelize.STRING(300), allowNull: false },
      product: { type: Sequelize.STRING(150), allowNull: true },
      quantity: { type: Sequelize.DECIMAL(14, 3), allowNull: true },
      unit: { type: Sequelize.ENUM(...UNITS), allowNull: true },
      funding_source: { type: Sequelize.ENUM(...FUNDING_SOURCES), allowNull: false },
      financial_account_id: { type: Sequelize.UUID, allowNull: true, references: { model: 'financial_accounts', key: 'id' }, onUpdate: 'RESTRICT', onDelete: 'RESTRICT' },
      funding_note: { type: Sequelize.STRING(200), allowNull: true },
      currency_code: { type: Sequelize.CHAR(3), allowNull: false },
      amount: { type: Sequelize.DECIMAL(18, 2), allowNull: false },
      exchange_rate: { type: Sequelize.DECIMAL(18, 6), allowNull: false, defaultValue: '1' },
      amount_base: { type: Sequelize.DECIMAL(18, 2), allowNull: false },
      notes: { type: Sequelize.STRING(1000), allowNull: true },
      status: { type: Sequelize.ENUM('confirmed', 'void'), allowNull: false, defaultValue: 'confirmed' },
      created_by_user_id: user(),
      voided_at: { type: Sequelize.DATE, allowNull: true },
      voided_by_user_id: user(),
      void_reason: { type: Sequelize.STRING(500), allowNull: true },
      ...timestamps,
    });

    await queryInterface.createTable('coffee_care_plans', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: { type: Sequelize.UUID, allowNull: false, references: { model: 'companies', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'RESTRICT' },
      lot_id: { type: Sequelize.UUID, allowNull: true, references: { model: 'coffee_lots', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'RESTRICT' },
      activity_type: { type: Sequelize.ENUM(...ACTIVITY_TYPES), allowNull: false },
      interval_value: { type: Sequelize.SMALLINT.UNSIGNED, allowNull: false },
      interval_unit: { type: Sequelize.ENUM('week', 'month'), allowNull: false },
      start_on: { type: Sequelize.DATEONLY, allowNull: false },
      notes: { type: Sequelize.STRING(500), allowNull: true },
      is_active: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
      created_by_user_id: user(),
      ...timestamps,
    });

    try {
      await queryInterface.addIndex('coffee_lots', ['company_id', 'code'], { name: 'coffee_lots_code_uq', unique: true });
      await queryInterface.addIndex('coffee_lots', ['company_id', 'name'], { name: 'coffee_lots_name_uq', unique: true });
      await queryInterface.sequelize.query(
        'ALTER TABLE coffee_lots ADD CONSTRAINT coffee_lots_values CHECK (trees > 0 AND first_harvest_months BETWEEN 6 AND 60 AND (area_hectares IS NULL OR area_hectares > 0))'
      );

      await queryInterface.addIndex('coffee_investments', ['company_id', 'code'], { name: 'coffee_investments_code_uq', unique: true });
      await queryInterface.addIndex('coffee_investments', ['company_id', 'investment_date'], { name: 'coffee_investments_date_idx' });
      await queryInterface.addIndex('coffee_investments', ['company_id', 'lot_id', 'activity_type', 'investment_date'], { name: 'coffee_investments_lot_idx' });
      await queryInterface.addIndex('coffee_investments', ['company_id', 'financial_account_id', 'investment_date'], { name: 'coffee_investments_account_idx' });
      await queryInterface.addIndex('coffee_investments', ['reverses_investment_id'], { name: 'coffee_investments_reverses_uq', unique: true });
      await queryInterface.sequelize.query('ALTER TABLE coffee_investments ADD CONSTRAINT coffee_investments_amount CHECK (amount > 0 AND amount_base >= 0 AND exchange_rate > 0)');
      await queryInterface.sequelize.query(
        "ALTER TABLE coffee_investments ADD CONSTRAINT coffee_investments_kind CHECK ((kind = 'investment' AND reverses_investment_id IS NULL AND code IS NOT NULL) OR (kind = 'reversal' AND reverses_investment_id IS NOT NULL))"
      );
      await queryInterface.sequelize.query(
        "ALTER TABLE coffee_investments ADD CONSTRAINT coffee_investments_funding CHECK ((funding_source = 'account') = (financial_account_id IS NOT NULL))"
      );
      await queryInterface.sequelize.query(
        'ALTER TABLE coffee_investments ADD CONSTRAINT coffee_investments_quantity CHECK ((quantity IS NULL AND unit IS NULL) OR (quantity > 0 AND unit IS NOT NULL))'
      );

      await queryInterface.addIndex('coffee_care_plans', ['company_id', 'lot_id', 'activity_type'], { name: 'coffee_care_plans_lot_idx' });
      await queryInterface.sequelize.query('ALTER TABLE coffee_care_plans ADD CONSTRAINT coffee_care_plans_interval CHECK (interval_value BETWEEN 1 AND 104)');

      await queryInterface.sequelize.transaction(async (transaction) => {
        const now = new Date();
        for (const permission of PERMISSIONS) {
          const [[existing]] = await queryInterface.sequelize.query('SELECT id FROM permissions WHERE `key` = ?', { replacements: [permission.key], transaction });
          if (!existing) {
            await queryInterface.bulkInsert(
              'permissions',
              [{ id: randomUUID(), key: permission.key, module: 'coffee', description: permission.description, created_at: now, updated_at: now }],
              { transaction }
            );
          }
        }
      });
    } catch (error) {
      await module.exports.down(queryInterface);
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query('DROP TABLE IF EXISTS coffee_care_plans');
    await queryInterface.sequelize.query('DROP TABLE IF EXISTS coffee_investments');
    await queryInterface.sequelize.query('DROP TABLE IF EXISTS coffee_lots');
    await queryInterface.sequelize.query("DELETE FROM company_sequences WHERE name IN ('coffee_lot', 'coffee_investment')");
    await queryInterface.sequelize.query(
      "DELETE rp FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE p.`key` IN ('coffee.read', 'coffee.manage', 'coffee.invest')"
    );
    await queryInterface.sequelize.query("DELETE FROM permissions WHERE `key` IN ('coffee.read', 'coffee.manage', 'coffee.invest')");
  },
};
