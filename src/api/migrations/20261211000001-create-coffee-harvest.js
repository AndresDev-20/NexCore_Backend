'use strict';

const { randomUUID } = require('node:crypto');

/**
 * NexCoffe: cosecha y ventas (Fase 35).
 *
 * - `coffee_pickers`: recolectores (lista propia, no son colaboradores de Nexoon).
 * - `coffee_picking_prices`: precio por kilo recogido desde una fecha. Cada
 *   pesaje guarda el precio con que se anotó: cambiar el precio no cambia lo
 *   que ya se debía.
 * - `coffee_weighings`: cada pesaje (mediodía, tarde…) de un recolector en un
 *   día y lote: kilos × precio = lo que se le debe. Se corrige o borra
 *   mientras no esté pagado; `payroll_id` lo amarra a la planilla que lo pagó.
 * - `coffee_payrolls` (PLA-0001): el pago de una semana (planilla) a uno o
 *   varios recolectores. Sale de una cuenta de NexCore (baja su saldo y el flujo
 *   de caja, no la utilidad de Nexoon), de un préstamo, de dinero propio u
 *   otro. Anular no borra: crea el compensatorio y libera los pesajes.
 * - `coffee_dry_batches` (SEC-0001): kilos de café pergamino seco que salieron
 *   del beneficio y secado (entradas a la bodega).
 * - `coffee_sales` (VCF-0001): ventas de pergamino seco por kilo, arroba
 *   (12,5 kg) o carga (125 kg). La plata entra a una cuenta de NexCore (sube su
 *   saldo y el flujo de caja, no la utilidad de Nexoon), en efectivo, a una
 *   cuenta personal u otro. Anular crea el compensatorio.
 * - Nuevas labores/gastos: «food» (alimentación) y «processing» (beneficio y secado).
 * - Permisos coffee.harvest y coffee.sell (sin rol base).
 */
const OLD_ACTIVITY_TYPES = ['fertilizer', 'foliar', 'pest_control', 'weeding', 'planting', 'labor', 'supplies', 'transport', 'other'];
const ACTIVITY_TYPES = ['fertilizer', 'foliar', 'pest_control', 'weeding', 'planting', 'labor', 'supplies', 'transport', 'food', 'processing', 'other'];
const PERMISSIONS = [
  { key: 'coffee.harvest', description: 'Anotar recolectores, pesajes y el precio por kilo de la cosecha de NexCoffe' },
  { key: 'coffee.sell', description: 'Registrar el café seco en bodega y las ventas de NexCoffe (puede usar cuentas de Nexoon)' },
];
const TABLES = ['coffee_sales', 'coffee_dry_batches', 'coffee_weighings', 'coffee_payrolls', 'coffee_picking_prices', 'coffee_pickers'];

module.exports = {
  async up(queryInterface, Sequelize) {
    const user = () => ({ type: Sequelize.UUID, allowNull: true, references: { model: 'users', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'SET NULL' });
    const company = () => ({ type: Sequelize.UUID, allowNull: false, references: { model: 'companies', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'RESTRICT' });
    const ref = (model) => ({ type: Sequelize.UUID, allowNull: true, references: { model, key: 'id' }, onUpdate: 'RESTRICT', onDelete: 'RESTRICT' });
    const timestamps = {
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
    };
    const voidFields = () => ({
      status: { type: Sequelize.ENUM('confirmed', 'void'), allowNull: false, defaultValue: 'confirmed' },
      created_by_user_id: user(),
      voided_at: { type: Sequelize.DATE, allowNull: true },
      voided_by_user_id: user(),
      void_reason: { type: Sequelize.STRING(500), allowNull: true },
    });

    await queryInterface.createTable('coffee_pickers', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: company(),
      name: { type: Sequelize.STRING(120), allowNull: false },
      document_number: { type: Sequelize.STRING(30), allowNull: true },
      phone: { type: Sequelize.STRING(30), allowNull: true },
      is_active: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
      notes: { type: Sequelize.STRING(500), allowNull: true },
      created_by_user_id: user(),
      ...timestamps,
    });

    await queryInterface.createTable('coffee_picking_prices', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: company(),
      effective_from: { type: Sequelize.DATEONLY, allowNull: false },
      price_per_kg: { type: Sequelize.DECIMAL(12, 2), allowNull: false },
      notes: { type: Sequelize.STRING(300), allowNull: true },
      created_by_user_id: user(),
      ...timestamps,
    });

    await queryInterface.createTable('coffee_payrolls', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: company(),
      code: { type: Sequelize.STRING(20), allowNull: true },
      kind: { type: Sequelize.ENUM('payroll', 'reversal'), allowNull: false, defaultValue: 'payroll' },
      reverses_payroll_id: ref('coffee_payrolls'),
      week_start: { type: Sequelize.DATEONLY, allowNull: false },
      week_end: { type: Sequelize.DATEONLY, allowNull: false },
      pay_date: { type: Sequelize.DATEONLY, allowNull: false },
      kilos: { type: Sequelize.DECIMAL(12, 2), allowNull: false },
      pickers: { type: Sequelize.SMALLINT.UNSIGNED, allowNull: false },
      // Lo pagado a cada recolector tal como quedó: [{ pickerId, name, kilos, amount, weighings }].
      breakdown: { type: Sequelize.JSON, allowNull: false },
      funding_source: { type: Sequelize.ENUM('account', 'loan', 'own', 'other'), allowNull: false },
      financial_account_id: ref('financial_accounts'),
      funding_note: { type: Sequelize.STRING(200), allowNull: true },
      currency_code: { type: Sequelize.CHAR(3), allowNull: false },
      amount: { type: Sequelize.DECIMAL(18, 2), allowNull: false },
      amount_base: { type: Sequelize.DECIMAL(18, 2), allowNull: false },
      notes: { type: Sequelize.STRING(1000), allowNull: true },
      ...voidFields(),
      ...timestamps,
    });

    await queryInterface.createTable('coffee_weighings', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: company(),
      picker_id: { ...ref('coffee_pickers'), allowNull: false },
      lot_id: ref('coffee_lots'),
      weigh_date: { type: Sequelize.DATEONLY, allowNull: false },
      slot: { type: Sequelize.ENUM('midday', 'evening', 'other'), allowNull: false, defaultValue: 'other' },
      kilos: { type: Sequelize.DECIMAL(10, 2), allowNull: false },
      price_per_kg: { type: Sequelize.DECIMAL(12, 2), allowNull: false },
      amount: { type: Sequelize.DECIMAL(18, 2), allowNull: false },
      payroll_id: ref('coffee_payrolls'),
      notes: { type: Sequelize.STRING(300), allowNull: true },
      created_by_user_id: user(),
      ...timestamps,
    });

    await queryInterface.createTable('coffee_dry_batches', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: company(),
      code: { type: Sequelize.STRING(20), allowNull: false },
      produced_on: { type: Sequelize.DATEONLY, allowNull: false },
      kilos: { type: Sequelize.DECIMAL(12, 2), allowNull: false },
      cherry_kilos: { type: Sequelize.DECIMAL(12, 2), allowNull: true },
      lot_id: ref('coffee_lots'),
      notes: { type: Sequelize.STRING(500), allowNull: true },
      created_by_user_id: user(),
      ...timestamps,
    });

    await queryInterface.createTable('coffee_sales', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: company(),
      code: { type: Sequelize.STRING(20), allowNull: true },
      kind: { type: Sequelize.ENUM('sale', 'reversal'), allowNull: false, defaultValue: 'sale' },
      reverses_sale_id: ref('coffee_sales'),
      sale_date: { type: Sequelize.DATEONLY, allowNull: false },
      buyer: { type: Sequelize.STRING(150), allowNull: false },
      quantity: { type: Sequelize.DECIMAL(12, 2), allowNull: false },
      quantity_unit: { type: Sequelize.ENUM('kg', 'arroba', 'carga'), allowNull: false },
      kilos: { type: Sequelize.DECIMAL(14, 3), allowNull: false },
      price_unit: { type: Sequelize.ENUM('kg', 'arroba', 'carga'), allowNull: false },
      unit_price: { type: Sequelize.DECIMAL(14, 2), allowNull: false },
      gross_amount: { type: Sequelize.DECIMAL(18, 2), allowNull: false },
      deductions: { type: Sequelize.DECIMAL(18, 2), allowNull: false, defaultValue: '0' },
      deduction_note: { type: Sequelize.STRING(200), allowNull: true },
      destination: { type: Sequelize.ENUM('account', 'cash', 'personal', 'other'), allowNull: false },
      financial_account_id: ref('financial_accounts'),
      destination_note: { type: Sequelize.STRING(200), allowNull: true },
      currency_code: { type: Sequelize.CHAR(3), allowNull: false },
      amount: { type: Sequelize.DECIMAL(18, 2), allowNull: false },
      amount_base: { type: Sequelize.DECIMAL(18, 2), allowNull: false },
      notes: { type: Sequelize.STRING(1000), allowNull: true },
      ...voidFields(),
      ...timestamps,
    });

    try {
      const q = (sql) => queryInterface.sequelize.query(sql);

      await queryInterface.addIndex('coffee_pickers', ['company_id', 'name'], { name: 'coffee_pickers_name_uq', unique: true });

      await queryInterface.addIndex('coffee_picking_prices', ['company_id', 'effective_from'], { name: 'coffee_picking_prices_date_uq', unique: true });
      await q('ALTER TABLE coffee_picking_prices ADD CONSTRAINT coffee_picking_prices_value CHECK (price_per_kg > 0)');

      await queryInterface.addIndex('coffee_payrolls', ['company_id', 'code'], { name: 'coffee_payrolls_code_uq', unique: true });
      await queryInterface.addIndex('coffee_payrolls', ['company_id', 'pay_date'], { name: 'coffee_payrolls_date_idx' });
      await queryInterface.addIndex('coffee_payrolls', ['company_id', 'financial_account_id', 'pay_date'], { name: 'coffee_payrolls_account_idx' });
      await queryInterface.addIndex('coffee_payrolls', ['reverses_payroll_id'], { name: 'coffee_payrolls_reverses_uq', unique: true });
      await q('ALTER TABLE coffee_payrolls ADD CONSTRAINT coffee_payrolls_values CHECK (amount > 0 AND amount_base >= 0 AND kilos > 0 AND pickers > 0 AND week_end >= week_start)');
      await q(
        "ALTER TABLE coffee_payrolls ADD CONSTRAINT coffee_payrolls_kind CHECK ((kind = 'payroll' AND reverses_payroll_id IS NULL AND code IS NOT NULL) OR (kind = 'reversal' AND reverses_payroll_id IS NOT NULL))"
      );
      await q("ALTER TABLE coffee_payrolls ADD CONSTRAINT coffee_payrolls_funding CHECK ((funding_source = 'account') = (financial_account_id IS NOT NULL))");

      await queryInterface.addIndex('coffee_weighings', ['company_id', 'weigh_date'], { name: 'coffee_weighings_date_idx' });
      await queryInterface.addIndex('coffee_weighings', ['company_id', 'picker_id', 'weigh_date'], { name: 'coffee_weighings_picker_idx' });
      await queryInterface.addIndex('coffee_weighings', ['payroll_id'], { name: 'coffee_weighings_payroll_idx' });
      await q('ALTER TABLE coffee_weighings ADD CONSTRAINT coffee_weighings_values CHECK (kilos > 0 AND price_per_kg > 0 AND amount > 0)');

      await queryInterface.addIndex('coffee_dry_batches', ['company_id', 'code'], { name: 'coffee_dry_batches_code_uq', unique: true });
      await queryInterface.addIndex('coffee_dry_batches', ['company_id', 'produced_on'], { name: 'coffee_dry_batches_date_idx' });
      await q('ALTER TABLE coffee_dry_batches ADD CONSTRAINT coffee_dry_batches_values CHECK (kilos > 0 AND (cherry_kilos IS NULL OR cherry_kilos > 0))');

      await queryInterface.addIndex('coffee_sales', ['company_id', 'code'], { name: 'coffee_sales_code_uq', unique: true });
      await queryInterface.addIndex('coffee_sales', ['company_id', 'sale_date'], { name: 'coffee_sales_date_idx' });
      await queryInterface.addIndex('coffee_sales', ['company_id', 'financial_account_id', 'sale_date'], { name: 'coffee_sales_account_idx' });
      await queryInterface.addIndex('coffee_sales', ['reverses_sale_id'], { name: 'coffee_sales_reverses_uq', unique: true });
      await q('ALTER TABLE coffee_sales ADD CONSTRAINT coffee_sales_values CHECK (quantity > 0 AND kilos > 0 AND unit_price > 0 AND gross_amount > 0 AND deductions >= 0 AND amount > 0 AND amount_base >= 0)');
      await q(
        "ALTER TABLE coffee_sales ADD CONSTRAINT coffee_sales_kind CHECK ((kind = 'sale' AND reverses_sale_id IS NULL AND code IS NOT NULL) OR (kind = 'reversal' AND reverses_sale_id IS NOT NULL))"
      );
      await q("ALTER TABLE coffee_sales ADD CONSTRAINT coffee_sales_destination CHECK ((destination = 'account') = (financial_account_id IS NOT NULL))");

      const activityEnum = { type: Sequelize.ENUM(...ACTIVITY_TYPES), allowNull: false };
      await queryInterface.changeColumn('coffee_investments', 'activity_type', activityEnum);
      await queryInterface.changeColumn('coffee_care_plans', 'activity_type', activityEnum);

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
      await module.exports.down(queryInterface, Sequelize);
      throw error;
    }
  },

  async down(queryInterface, Sequelize) {
    for (const table of TABLES) await queryInterface.sequelize.query(`DROP TABLE IF EXISTS ${table}`);
    // Las labores nuevas vuelven a «other» antes de quitar los valores del ENUM.
    for (const table of ['coffee_investments', 'coffee_care_plans']) {
      await queryInterface.sequelize.query(`UPDATE ${table} SET activity_type = 'other' WHERE activity_type IN ('food', 'processing')`);
      await queryInterface.changeColumn(table, 'activity_type', { type: Sequelize.ENUM(...OLD_ACTIVITY_TYPES), allowNull: false });
    }
    await queryInterface.sequelize.query("DELETE FROM company_sequences WHERE name IN ('coffee_payroll', 'coffee_sale', 'coffee_dry_batch')");
    await queryInterface.sequelize.query(
      "DELETE rp FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE p.`key` IN ('coffee.harvest', 'coffee.sell')"
    );
    await queryInterface.sequelize.query("DELETE FROM permissions WHERE `key` IN ('coffee.harvest', 'coffee.sell')");
  },
};
