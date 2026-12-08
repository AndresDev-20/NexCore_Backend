'use strict';

/** Crea las preferencias por defecto de cada empresa que aún no las tenga. */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      INSERT INTO company_settings (company_id, created_at, updated_at)
      SELECT c.id, NOW(), NOW()
      FROM companies c
      LEFT JOIN company_settings s ON s.company_id = c.id
      WHERE s.company_id IS NULL
    `);
  },

  async down(queryInterface) {
    await queryInterface.bulkDelete('company_settings', null, {});
  },
};
