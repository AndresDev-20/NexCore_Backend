'use strict';

/** Próximo número de un consecutivo de la empresa (ver sequence.service). */
module.exports = (sequelize, DataTypes) => {
  const CompanySequence = sequelize.define(
    'CompanySequence',
    {
      companyId: { type: DataTypes.UUID, primaryKey: true, field: 'company_id' },
      name: { type: DataTypes.STRING(40), primaryKey: true },
      nextValue: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 1, field: 'next_value' },
    },
    { tableName: 'company_sequences' }
  );

  return CompanySequence;
};
