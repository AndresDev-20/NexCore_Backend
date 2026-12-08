'use strict';

const { currencyInfo } = require('../../utils/currency-info');

const INITIAL_CURRENCIES = ['COP', 'USD', 'EUR'];

/**
 * Monedas iniciales: COP (base), USD y EUR, habilitadas para cada empresa.
 * La moneda base de cada empresa también se agrega al catálogo si faltara.
 */
module.exports = {
  async up(queryInterface) {
    const [companies] = await queryInterface.sequelize.query(
      'SELECT id, base_currency FROM companies'
    );
    const codes = new Set([...INITIAL_CURRENCIES, ...companies.map((c) => c.base_currency)]);
    const now = new Date();

    const [existing] = await queryInterface.sequelize.query('SELECT code FROM currencies');
    const existingCodes = new Set(existing.map((row) => row.code));
    const missing = [...codes]
      .filter((code) => !existingCodes.has(code))
      .map((code) => ({ ...currencyInfo(code), created_at: now, updated_at: now }));
    if (missing.length > 0) await queryInterface.bulkInsert('currencies', missing);

    for (const company of companies) {
      const companyCodes = new Set([company.base_currency, ...INITIAL_CURRENCIES]);
      for (const code of companyCodes) {
        await queryInterface.sequelize.query(
          `INSERT IGNORE INTO company_currencies (company_id, currency_code, is_active, created_at, updated_at)
           VALUES (?, ?, 1, NOW(), NOW())`,
          { replacements: [company.id, code] }
        );
      }
    }
  },

  async down(queryInterface) {
    await queryInterface.bulkDelete('company_currencies', null, {});
  },
};
