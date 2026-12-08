'use strict';

const { randomUUID } = require('node:crypto');
const { PERMISSIONS } = require('../../constants/permissions');

/** Carga el catálogo de permisos. Solo inserta los que todavía no existen. */
module.exports = {
  async up(queryInterface) {
    const [rows] = await queryInterface.sequelize.query('SELECT `key` FROM permissions');
    const existing = new Set(rows.map((row) => row.key));
    const now = new Date();

    const missing = PERMISSIONS.filter((permission) => !existing.has(permission.key)).map(
      (permission) => ({
        id: randomUUID(),
        key: permission.key,
        module: permission.module,
        description: permission.description,
        created_at: now,
        updated_at: now,
      })
    );

    if (missing.length > 0) await queryInterface.bulkInsert('permissions', missing);
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.bulkDelete('permissions', {
      key: { [Sequelize.Op.in]: PERMISSIONS.map((permission) => permission.key) },
    });
  },
};
