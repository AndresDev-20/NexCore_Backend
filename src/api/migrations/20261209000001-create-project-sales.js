'use strict';

const { randomUUID } = require('node:crypto');

/**
 * Ventas de proyectos (Fase 32, tarea 32.1).
 *
 * Un proyecto es un software de Nexoon con su PRECIO DE LISTA fijo
 * (projects.development_price) y se vende a muchos clientes. Cada venta
 * (`project_sales`, VEN-0001) guarda su cliente, el precio de lista copiado,
 * el precio acordado (descuento o regalo = 0), las fechas de entrega y su plan
 * de pagos: las cuotas son cuentas por cobrar con `project_sale_id`. Puede
 * dejar enlazado el contrato de mensualidad (hosting y mantenimiento).
 *
 * Datos que ya existen: cada proyecto con cliente se convierte en una venta a
 * ese cliente (precio acordado = lo facturado de ese proyecto a ese cliente;
 * si no hay nada facturado, el precio del proyecto), se le enlazan sus cuentas
 * por cobrar y su contrato vigente, y el proyecto deja de tener cliente y
 * oportunidad (pasan a la venta).
 *
 * Además: periodicidad «cada 2 años» (biennial) en servicios recurrentes y
 * planes de producto, y el permiso `projects.sell`.
 */
const PERMISSION = { key: 'projects.sell', description: 'Registrar ventas de proyectos (cuotas por cobrar y contrato de mensualidad)' };
const PERMISSION_ROLES = ['superadmin', 'admin', 'finance'];
const CYCLES_OLD = ['monthly', 'quarterly', 'semiannual', 'annual'];
const CYCLES_NEW = [...CYCLES_OLD, 'biennial'];
const SALE_SEQUENCE = 'project_sale';
const SALE_PREFIX = 'VEN-';

async function foreignKeyName(queryInterface, table, column, transaction) {
  const [[row]] = await queryInterface.sequelize.query(
    `SELECT CONSTRAINT_NAME AS name FROM information_schema.KEY_COLUMN_USAGE
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL`,
    { replacements: [table, column], transaction }
  );
  return row?.name ?? null;
}

async function dropColumnWithKeys(queryInterface, table, column) {
  const fk = await foreignKeyName(queryInterface, table, column);
  if (fk) await queryInterface.sequelize.query(`ALTER TABLE \`${table}\` DROP FOREIGN KEY \`${fk}\``);
  await queryInterface.removeColumn(table, column);
}

const pad = (value) => `${SALE_PREFIX}${String(value).padStart(4, '0')}`;

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('project_sales', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: { type: Sequelize.UUID, allowNull: false, references: { model: 'companies', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'RESTRICT' },
      code: { type: Sequelize.STRING(20), allowNull: false },
      project_id: { type: Sequelize.UUID, allowNull: false, references: { model: 'projects', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'RESTRICT' },
      client_id: { type: Sequelize.UUID, allowNull: false, references: { model: 'clients', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'RESTRICT' },
      opportunity_id: { type: Sequelize.UUID, allowNull: true, references: { model: 'opportunities', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'SET NULL' },
      contract_id: { type: Sequelize.UUID, allowNull: true, references: { model: 'contracts', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'SET NULL' },
      category_id: { type: Sequelize.UUID, allowNull: true, references: { model: 'categories', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'RESTRICT' },
      sale_date: { type: Sequelize.DATEONLY, allowNull: false },
      currency_code: { type: Sequelize.CHAR(3), allowNull: false },
      // Precio de lista del proyecto el día de la venta (en la moneda del proyecto).
      list_price: { type: Sequelize.DECIMAL(18, 2), allowNull: true },
      list_currency_code: { type: Sequelize.CHAR(3), allowNull: true },
      agreed_price: { type: Sequelize.DECIMAL(18, 2), allowNull: false },
      start_date: { type: Sequelize.DATEONLY, allowNull: true },
      estimated_delivery_date: { type: Sequelize.DATEONLY, allowNull: true },
      actual_delivery_date: { type: Sequelize.DATEONLY, allowNull: true },
      status: { type: Sequelize.ENUM('in_progress', 'delivered', 'cancelled'), allowNull: false, defaultValue: 'in_progress' },
      notes: { type: Sequelize.STRING(1000), allowNull: true },
      created_by_user_id: { type: Sequelize.UUID, allowNull: true, references: { model: 'users', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'SET NULL' },
      cancelled_at: { type: Sequelize.DATE, allowNull: true },
      cancelled_by_user_id: { type: Sequelize.UUID, allowNull: true, references: { model: 'users', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'SET NULL' },
      cancel_reason: { type: Sequelize.STRING(500), allowNull: true },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
    });

    try {
      await queryInterface.addIndex('project_sales', ['company_id', 'code'], { name: 'project_sales_code_uq', unique: true });
      await queryInterface.addIndex('project_sales', ['company_id', 'project_id', 'status'], { name: 'project_sales_project_idx' });
      await queryInterface.addIndex('project_sales', ['company_id', 'client_id', 'status'], { name: 'project_sales_client_idx' });
      await queryInterface.sequelize.query(
        'ALTER TABLE project_sales ADD CONSTRAINT project_sales_amounts CHECK (agreed_price >= 0 AND (list_price IS NULL OR list_price >= 0))'
      );
      await queryInterface.sequelize.query(
        'ALTER TABLE project_sales ADD CONSTRAINT project_sales_list CHECK ((list_price IS NULL) = (list_currency_code IS NULL))'
      );

      await queryInterface.addColumn('receivables', 'project_sale_id', {
        type: Sequelize.UUID,
        allowNull: true,
        references: { model: 'project_sales', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
        after: 'project_id',
      });
      await queryInterface.addIndex('receivables', ['project_sale_id', 'due_date'], { name: 'receivables_project_sale_idx' });

      await queryInterface.changeColumn('recurring_services', 'billing_cycle', { type: Sequelize.ENUM(...CYCLES_NEW), allowNull: false });
      await queryInterface.changeColumn('product_plans', 'billing_cycle', { type: Sequelize.ENUM(...CYCLES_NEW), allowNull: false });

      await queryInterface.sequelize.transaction(async (transaction) => {
        const q = (sql, replacements) => queryInterface.sequelize.query(sql, { replacements, transaction });

        // 1. Cada proyecto con cliente → una venta a ese cliente.
        const [projects] = await q(
          `SELECT p.id, p.company_id, p.client_id, p.opportunity_id, p.status, p.start_date, p.estimated_delivery_date,
                  p.actual_delivery_date, p.development_price, p.currency_code, DATE(p.created_at) AS created_on
             FROM projects p WHERE p.client_id IS NOT NULL ORDER BY p.company_id, p.code`
        );
        const now = new Date();
        for (const p of projects) {
          const [docs] = await q(
            `SELECT currency_code, SUM(total) AS total, MIN(category_id) AS category_id, MIN(issue_date) AS first_issue
               FROM receivables
              WHERE company_id = ? AND project_id = ? AND client_id = ? AND status IN ('issued', 'partially_paid', 'paid')
              GROUP BY currency_code ORDER BY SUM(total) DESC`,
            [p.company_id, p.id, p.client_id]
          );
          const main = docs[0];
          const currency = main?.currency_code ?? p.currency_code;
          const agreed = main ? main.total : p.development_price ?? '0';

          await q(
            `INSERT INTO company_sequences (company_id, name, next_value, created_at, updated_at) VALUES (?, ?, 2, NOW(), NOW())
             ON DUPLICATE KEY UPDATE next_value = next_value + 1, updated_at = NOW()`,
            [p.company_id, SALE_SEQUENCE]
          );
          const [[seq]] = await q('SELECT next_value - 1 AS value FROM company_sequences WHERE company_id = ? AND name = ?', [p.company_id, SALE_SEQUENCE]);

          const [[contract]] = await q(
            `SELECT id FROM contracts WHERE company_id = ? AND project_id = ? AND client_id = ? AND status <> 'cancelled'
              ORDER BY FIELD(status, 'active', 'suspended', 'draft', 'ended'), created_at DESC LIMIT 1`,
            [p.company_id, p.id, p.client_id]
          );
          const cancelled = p.status === 'cancelled';
          const id = randomUUID();
          await queryInterface.bulkInsert(
            'project_sales',
            [
              {
                id,
                company_id: p.company_id,
                code: pad(Number(seq.value)),
                project_id: p.id,
                client_id: p.client_id,
                opportunity_id: p.opportunity_id,
                contract_id: contract?.id ?? null,
                category_id: main?.category_id ?? null,
                sale_date: main?.first_issue ?? p.start_date ?? p.created_on,
                currency_code: currency,
                list_price: p.development_price,
                list_currency_code: p.development_price === null ? null : p.currency_code,
                agreed_price: agreed,
                start_date: p.start_date,
                estimated_delivery_date: p.estimated_delivery_date,
                actual_delivery_date: p.actual_delivery_date,
                status: cancelled ? 'cancelled' : p.actual_delivery_date ? 'delivered' : 'in_progress',
                notes: 'Venta creada al pasar a ventas de proyectos (Fase 32).',
                cancelled_at: cancelled ? now : null,
                cancel_reason: cancelled ? 'El proyecto estaba cancelado' : null,
                created_at: now,
                updated_at: now,
              },
            ],
            { transaction }
          );
          await q('UPDATE receivables SET project_sale_id = ? WHERE company_id = ? AND project_id = ? AND client_id = ?', [
            id, p.company_id, p.id, p.client_id,
          ]);
        }

        // 2. Permiso nuevo y roles base.
        const [[existing]] = await q('SELECT id FROM permissions WHERE `key` = ?', [PERMISSION.key]);
        const permissionId = existing?.id ?? randomUUID();
        if (!existing) {
          await queryInterface.bulkInsert(
            'permissions',
            [{ id: permissionId, key: PERMISSION.key, module: 'projects', description: PERMISSION.description, created_at: now, updated_at: now }],
            { transaction }
          );
        }
        const [roles] = await q(
          `SELECT r.id FROM roles r WHERE r.is_system = 1 AND r.slug IN (?)
             AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = r.id AND rp.permission_id = ?)`,
          [PERMISSION_ROLES, permissionId]
        );
        if (roles.length) {
          await queryInterface.bulkInsert('role_permissions', roles.map((r) => ({ role_id: r.id, permission_id: permissionId, created_at: now })), { transaction });
        }
      });

      // 3. El proyecto deja de tener cliente y oportunidad (ahora son de cada venta).
      await dropColumnWithKeys(queryInterface, 'projects', 'client_id');
      await dropColumnWithKeys(queryInterface, 'projects', 'opportunity_id');
    } catch (error) {
      await module.exports.down(queryInterface, Sequelize);
      throw error;
    }
  },

  async down(queryInterface, Sequelize) {
    const [[hasClient]] = await queryInterface.sequelize.query(
      "SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'projects' AND COLUMN_NAME = 'client_id'"
    );
    if (!Number(hasClient.n)) {
      await queryInterface.addColumn('projects', 'client_id', {
        type: Sequelize.UUID, allowNull: true, references: { model: 'clients', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'RESTRICT', after: 'category',
      });
      await queryInterface.addColumn('projects', 'opportunity_id', {
        type: Sequelize.UUID, allowNull: true, references: { model: 'opportunities', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'SET NULL', after: 'client_id',
      });
      // Mejor esfuerzo: el cliente de la primera venta vigente de cada proyecto.
      await queryInterface.sequelize.query(
        `UPDATE projects p JOIN (
            SELECT s.project_id, s.client_id, s.opportunity_id,
                   ROW_NUMBER() OVER (PARTITION BY s.project_id ORDER BY s.status = 'cancelled', s.sale_date, s.created_at) AS n
              FROM project_sales s) f ON f.project_id = p.id AND f.n = 1
            SET p.client_id = f.client_id, p.opportunity_id = f.opportunity_id`
      );
    }

    const [[hasColumn]] = await queryInterface.sequelize.query(
      "SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'receivables' AND COLUMN_NAME = 'project_sale_id'"
    );
    if (Number(hasColumn.n)) {
      const fk = await foreignKeyName(queryInterface, 'receivables', 'project_sale_id');
      if (fk) await queryInterface.sequelize.query(`ALTER TABLE receivables DROP FOREIGN KEY \`${fk}\``);
      await queryInterface.sequelize.query('ALTER TABLE receivables DROP INDEX receivables_project_sale_idx').catch(() => {});
      await queryInterface.removeColumn('receivables', 'project_sale_id');
    }
    await queryInterface.sequelize.query('DROP TABLE IF EXISTS project_sales');
    await queryInterface.sequelize.query("DELETE FROM company_sequences WHERE name = 'project_sale'");
    await queryInterface.sequelize.query(
      "DELETE rp FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE p.`key` = 'projects.sell'"
    );
    await queryInterface.sequelize.query("DELETE FROM permissions WHERE `key` = 'projects.sell'");
    const [[biennial]] = await queryInterface.sequelize.query(
      "SELECT (SELECT COUNT(*) FROM recurring_services WHERE billing_cycle = 'biennial') + (SELECT COUNT(*) FROM product_plans WHERE billing_cycle = 'biennial') AS n"
    );
    if (!Number(biennial.n)) {
      await queryInterface.changeColumn('recurring_services', 'billing_cycle', { type: Sequelize.ENUM(...CYCLES_OLD), allowNull: false });
      await queryInterface.changeColumn('product_plans', 'billing_cycle', { type: Sequelize.ENUM(...CYCLES_OLD), allowNull: false });
    }
  },
};
