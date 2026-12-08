'use strict';

const { randomUUID } = require('node:crypto');
const { DEFAULT_CATEGORIES, DEFAULT_PAYMENT_METHODS } = require('../../constants/catalogs');

/**
 * Categorías y métodos de pago iniciales (marcados como de sistema) para cada
 * empresa. Solo inserta los que falten, comparando por nombre.
 */
module.exports = {
  async up(queryInterface) {
    const [companies] = await queryInterface.sequelize.query('SELECT id FROM companies');
    const now = new Date();

    for (const { id: companyId } of companies) {
      const [existingCategories] = await queryInterface.sequelize.query(
        'SELECT type, name FROM categories WHERE company_id = ? AND parent_id IS NULL',
        { replacements: [companyId] }
      );
      const existing = new Set(existingCategories.map((c) => `${c.type}:${c.name.toLowerCase()}`));

      const categories = Object.entries(DEFAULT_CATEGORIES).flatMap(([type, names]) =>
        names
          .map((name, index) => ({ type, name, index }))
          .filter(({ type: t, name }) => !existing.has(`${t}:${name.toLowerCase()}`))
          .map(({ name, index }) => ({
            id: randomUUID(),
            company_id: companyId,
            type,
            parent_id: null,
            name,
            is_system: true,
            is_active: true,
            sort_order: (index + 1) * 10,
            created_at: now,
            updated_at: now,
          }))
      );
      if (categories.length > 0) await queryInterface.bulkInsert('categories', categories);

      const [existingMethods] = await queryInterface.sequelize.query(
        'SELECT name FROM payment_methods WHERE company_id = ?',
        { replacements: [companyId] }
      );
      const existingNames = new Set(existingMethods.map((m) => m.name.toLowerCase()));
      const methods = DEFAULT_PAYMENT_METHODS.map((method, index) => ({ ...method, index }))
        .filter(({ name }) => !existingNames.has(name.toLowerCase()))
        .map(({ name, type, index }) => ({
          id: randomUUID(),
          company_id: companyId,
          name,
          type,
          is_system: true,
          is_active: true,
          sort_order: (index + 1) * 10,
          created_at: now,
          updated_at: now,
        }));
      if (methods.length > 0) await queryInterface.bulkInsert('payment_methods', methods);
    }
  },

  async down(queryInterface) {
    await queryInterface.bulkDelete('payment_methods', { is_system: true });
    await queryInterface.sequelize.query('DELETE FROM categories WHERE is_system = 1 AND parent_id IS NULL');
  },
};
