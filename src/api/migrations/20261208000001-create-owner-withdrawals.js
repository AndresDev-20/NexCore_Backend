'use strict';

const { randomUUID } = require('node:crypto');

/**
 * Gastos personales: retiros del dueño (Fase 31, tarea 31.1).
 *
 * - `categories.type` suma 'personal' (Transporte, Alimentación, Moto…). Las
 *   empresas que ya existen reciben las categorías iniciales aquí; en una base
 *   nueva las crea el seeder (constants/catalogs.js).
 * - `owner_withdrawals`: dinero que el dueño saca de una cuenta para gastos
 *   personales. Baja el saldo de la cuenta y el flujo de caja, pero NO es un
 *   gasto del negocio (no cambia la utilidad). Confirmado al registrarse con
 *   código RET-0001; anular no borra: crea un movimiento compensatorio
 *   (kind 'reversal') con la fecha de la anulación, como los traslados.
 *   Importes DECIMAL en la moneda de la cuenta, con la tasa a la moneda base.
 * - Permiso `finance.personal` (ver el detalle y registrar o anular). Ningún
 *   rol base lo trae: el superadministrador lo tiene siempre.
 */
const PERSONAL_CATEGORIES = ['Transporte', 'Alimentación', 'Moto y vehículo', 'Compras personales', 'Salud', 'Hogar', 'Otros gastos personales'];
const PERMISSION = { key: 'finance.personal', description: 'Ver y registrar gastos personales (retiros del dueño)' };

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.changeColumn('categories', 'type', { type: Sequelize.ENUM('income', 'expense', 'personal'), allowNull: false });

    await queryInterface.createTable('owner_withdrawals', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: { type: Sequelize.UUID, allowNull: false, references: { model: 'companies', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'RESTRICT' },
      code: { type: Sequelize.STRING(20), allowNull: true },
      kind: { type: Sequelize.ENUM('withdrawal', 'reversal'), allowNull: false, defaultValue: 'withdrawal' },
      // RESTRICT (no CASCADE): MySQL no admite un CHECK sobre columnas con acción en cascada. Los UUID no cambian.
      reverses_withdrawal_id: { type: Sequelize.UUID, allowNull: true, references: { model: 'owner_withdrawals', key: 'id' }, onUpdate: 'RESTRICT', onDelete: 'RESTRICT' },
      financial_account_id: { type: Sequelize.UUID, allowNull: false, references: { model: 'financial_accounts', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'RESTRICT' },
      category_id: { type: Sequelize.UUID, allowNull: true, references: { model: 'categories', key: 'id' }, onUpdate: 'RESTRICT', onDelete: 'RESTRICT' },
      withdrawal_date: { type: Sequelize.DATEONLY, allowNull: false },
      currency_code: { type: Sequelize.CHAR(3), allowNull: false },
      amount: { type: Sequelize.DECIMAL(18, 2), allowNull: false },
      exchange_rate: { type: Sequelize.DECIMAL(18, 6), allowNull: false, defaultValue: '1' },
      amount_base: { type: Sequelize.DECIMAL(18, 2), allowNull: false },
      description: { type: Sequelize.STRING(300), allowNull: false },
      notes: { type: Sequelize.STRING(1000), allowNull: true },
      status: { type: Sequelize.ENUM('confirmed', 'void'), allowNull: false, defaultValue: 'confirmed' },
      created_by_user_id: { type: Sequelize.UUID, allowNull: true, references: { model: 'users', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'SET NULL' },
      voided_at: { type: Sequelize.DATE, allowNull: true },
      voided_by_user_id: { type: Sequelize.UUID, allowNull: true, references: { model: 'users', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'SET NULL' },
      void_reason: { type: Sequelize.STRING(500), allowNull: true },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
    });

    try {
      await queryInterface.addIndex('owner_withdrawals', ['company_id', 'code'], { name: 'owner_withdrawals_code_uq', unique: true });
      await queryInterface.addIndex('owner_withdrawals', ['company_id', 'withdrawal_date'], { name: 'owner_withdrawals_date_idx' });
      await queryInterface.addIndex('owner_withdrawals', ['company_id', 'financial_account_id', 'withdrawal_date'], { name: 'owner_withdrawals_account_idx' });
      await queryInterface.addIndex('owner_withdrawals', ['reverses_withdrawal_id'], { name: 'owner_withdrawals_reverses_uq', unique: true });
      await queryInterface.sequelize.query('ALTER TABLE owner_withdrawals ADD CONSTRAINT owner_withdrawals_amount CHECK (amount > 0 AND amount_base >= 0 AND exchange_rate > 0)');
      await queryInterface.sequelize.query(
        "ALTER TABLE owner_withdrawals ADD CONSTRAINT owner_withdrawals_kind CHECK ((kind = 'withdrawal' AND reverses_withdrawal_id IS NULL AND category_id IS NOT NULL) OR (kind = 'reversal' AND reverses_withdrawal_id IS NOT NULL))"
      );

      await queryInterface.sequelize.transaction(async (transaction) => {
        // Categorías personales para las empresas que ya existen (sin repetir nombres).
        const [companies] = await queryInterface.sequelize.query('SELECT id FROM companies', { transaction });
        const now = new Date();
        for (const company of companies) {
          const [existing] = await queryInterface.sequelize.query("SELECT LOWER(name) AS name FROM categories WHERE company_id = ? AND type = 'personal'", {
            replacements: [company.id],
            transaction,
          });
          const taken = new Set(existing.map((c) => c.name));
          const rows = PERSONAL_CATEGORIES.map((name, index) => ({ name, index }))
            .filter(({ name }) => !taken.has(name.toLowerCase()))
            .map(({ name, index }) => ({
              id: randomUUID(), company_id: company.id, type: 'personal', parent_id: null, name, is_system: true, is_active: true, sort_order: (index + 1) * 10, created_at: now, updated_at: now,
            }));
          if (rows.length) await queryInterface.bulkInsert('categories', rows, { transaction });
        }

        const [[permission]] = await queryInterface.sequelize.query('SELECT id FROM permissions WHERE `key` = ?', { replacements: [PERMISSION.key], transaction });
        if (!permission) {
          await queryInterface.bulkInsert(
            'permissions',
            [{ id: randomUUID(), key: PERMISSION.key, module: 'finance', description: PERMISSION.description, created_at: now, updated_at: now }],
            { transaction }
          );
        }
      });
    } catch (error) {
      await module.exports.down(queryInterface, Sequelize);
      throw error;
    }
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.sequelize.query('DROP TABLE IF EXISTS owner_withdrawals');
    await queryInterface.sequelize.query(
      "DELETE rp FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE p.`key` = 'finance.personal'"
    );
    await queryInterface.sequelize.query("DELETE FROM permissions WHERE `key` = 'finance.personal'");
    await queryInterface.sequelize.query("DELETE FROM categories WHERE type = 'personal'");
    await queryInterface.changeColumn('categories', 'type', { type: Sequelize.ENUM('income', 'expense'), allowNull: false });
  },
};
