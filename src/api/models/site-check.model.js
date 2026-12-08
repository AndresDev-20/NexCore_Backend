'use strict';

/** Una revisión HTTP de un sitio (Fase 29; se conservan 14 días). */
module.exports = (sequelize, DataTypes) =>
  sequelize.define(
    'SiteCheck',
    {
      id: { type: DataTypes.BIGINT.UNSIGNED, autoIncrement: true, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      siteId: { type: DataTypes.UUID, allowNull: false, field: 'site_id' },
      checkedAt: { type: DataTypes.DATE(3), allowNull: false, field: 'checked_at' },
      ok: { type: DataTypes.BOOLEAN, allowNull: false },
      statusCode: { type: DataTypes.SMALLINT.UNSIGNED, field: 'status_code' },
      responseMs: { type: DataTypes.INTEGER.UNSIGNED, field: 'response_ms' },
      error: { type: DataTypes.STRING(300) },
    },
    { tableName: 'site_checks', timestamps: false }
  );
