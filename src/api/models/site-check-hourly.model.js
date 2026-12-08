'use strict';

/** Resumen por hora de las revisiones de un sitio (Fase 29; 13 meses). */
module.exports = (sequelize, DataTypes) =>
  sequelize.define(
    'SiteCheckHourly',
    {
      siteId: { type: DataTypes.UUID, primaryKey: true, field: 'site_id' },
      hour: { type: DataTypes.DATE, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      checks: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: false },
      failures: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: false },
      avgMs: { type: DataTypes.INTEGER.UNSIGNED, field: 'avg_ms' },
      maxMs: { type: DataTypes.INTEGER.UNSIGNED, field: 'max_ms' },
    },
    { tableName: 'site_check_hourly', timestamps: false }
  );
