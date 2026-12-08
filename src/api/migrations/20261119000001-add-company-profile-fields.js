'use strict';

/**
 * Datos de identificación y contacto de la empresa.
 * La moneda base NO se modifica por API: cambiarla después de registrar
 * movimientos financieros alteraría todos los cálculos históricos.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const transaction = await queryInterface.sequelize.transaction();
    try {
      await queryInterface.addColumn(
        'companies',
        'tax_id_type',
        {
          type: Sequelize.ENUM('NIT', 'CC', 'CE', 'RUT', 'PASSPORT', 'OTHER'),
          allowNull: true,
          after: 'legal_name',
        },
        { transaction }
      );
      await queryInterface.addColumn(
        'companies',
        'tax_id_dv',
        { type: Sequelize.CHAR(1), allowNull: true, after: 'tax_id' },
        { transaction }
      );
      const contactColumns = [
        ['address', Sequelize.STRING(200)],
        ['city', Sequelize.STRING(100)],
        ['phone', Sequelize.STRING(30)],
        ['email', Sequelize.STRING(160)],
        ['website', Sequelize.STRING(200)],
      ];
      let after = 'country_code';
      for (const [name, type] of contactColumns) {
        await queryInterface.addColumn(
          'companies',
          name,
          { type, allowNull: true, after },
          { transaction }
        );
        after = name;
      }
      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },

  async down(queryInterface) {
    for (const column of ['website', 'email', 'phone', 'city', 'address', 'tax_id_dv', 'tax_id_type']) {
      await queryInterface.removeColumn('companies', column);
    }
  },
};
