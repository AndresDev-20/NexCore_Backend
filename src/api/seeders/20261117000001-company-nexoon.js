'use strict';

const { randomUUID } = require('node:crypto');

/**
 * Empresa inicial: Nexoon. Es el registro base del sistema (no son datos
 * empresariales ficticios). Razón social y NIT se completan en Configuración.
 */
module.exports = {
  async up(queryInterface) {
    const [existing] = await queryInterface.sequelize.query(
      "SELECT id FROM companies WHERE slug = 'nexoon' LIMIT 1"
    );
    if (existing.length > 0) return;

    await queryInterface.bulkInsert('companies', [
      {
        id: randomUUID(),
        name: 'Nexoon',
        slug: 'nexoon',
        legal_name: null,
        tax_id: null,
        country_code: 'CO',
        base_currency: 'COP',
        timezone: 'America/Bogota',
        status: 'active',
        created_at: new Date(),
        updated_at: new Date(),
      },
    ]);
  },

  async down(queryInterface) {
    await queryInterface.bulkDelete('companies', { slug: 'nexoon' });
  },
};
