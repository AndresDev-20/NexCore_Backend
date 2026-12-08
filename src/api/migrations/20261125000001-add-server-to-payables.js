'use strict';

/**
 * Cuentas por pagar de servidores (Fase 15, tarea 15.3).
 *
 * `payables.server_id`: la factura del VPS (u otro servidor) se registra contra
 * el servidor y su costo se reparte entre proyectos según el prorrateo vigente
 * en la fecha de emisión. Una cuenta por pagar va a un proyecto (costo directo)
 * o a un servidor (costo compartido), nunca a los dos: así el costo no se
 * imputa dos veces.
 *
 * MySQL no admite un CHECK sobre columnas con FK en CASCADE: la FK de
 * project_id se recrea como RESTRICT/RESTRICT (los id son UUID que no cambian).
 */
async function foreignKeyName(queryInterface, column) {
  const [rows] = await queryInterface.sequelize.query(
    `SELECT CONSTRAINT_NAME AS name FROM information_schema.KEY_COLUMN_USAGE
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payables' AND COLUMN_NAME = :column AND REFERENCED_TABLE_NAME IS NOT NULL`,
    { replacements: { column } }
  );
  return rows[0]?.name;
}

async function recreateProjectFk(queryInterface, onUpdate) {
  const name = await foreignKeyName(queryInterface, 'project_id');
  if (name) await queryInterface.removeConstraint('payables', name);
  await queryInterface.addConstraint('payables', {
    fields: ['project_id'],
    type: 'foreign key',
    name: 'payables_project_fk',
    references: { table: 'projects', field: 'id' },
    onUpdate,
    onDelete: 'RESTRICT',
  });
}

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('payables', 'server_id', {
      type: Sequelize.UUID,
      allowNull: true,
      after: 'project_id',
      references: { model: 'servers', key: 'id' },
      onUpdate: 'RESTRICT',
      onDelete: 'RESTRICT',
    });
    try {
      await queryInterface.addIndex('payables', ['company_id', 'server_id', 'issue_date'], { name: 'payables_server_idx' });
      await recreateProjectFk(queryInterface, 'RESTRICT');
      await queryInterface.sequelize.query('ALTER TABLE payables ADD CONSTRAINT payables_project_or_server CHECK (project_id IS NULL OR server_id IS NULL)');
    } catch (error) {
      await queryInterface.removeColumn('payables', 'server_id').catch(() => {});
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query('ALTER TABLE payables DROP CHECK payables_project_or_server');
    await recreateProjectFk(queryInterface, 'CASCADE');
    const serverFk = await foreignKeyName(queryInterface, 'server_id');
    if (serverFk) await queryInterface.removeConstraint('payables', serverFk);
    await queryInterface.removeIndex('payables', 'payables_server_idx');
    await queryInterface.removeColumn('payables', 'server_id');
  },
};
