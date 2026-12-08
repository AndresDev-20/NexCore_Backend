'use strict';

/** Un reporte del agente de un servidor (Fase 29; se conservan 14 días). */
module.exports = (sequelize, DataTypes) =>
  sequelize.define(
    'ServerMetric',
    {
      id: { type: DataTypes.BIGINT.UNSIGNED, autoIncrement: true, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      serverId: { type: DataTypes.UUID, allowNull: false, field: 'server_id' },
      recordedAt: { type: DataTypes.DATE(3), allowNull: false, field: 'recorded_at' },
      cpuPct: { type: DataTypes.DECIMAL(5, 2), field: 'cpu_pct' },
      memoryPct: { type: DataTypes.DECIMAL(5, 2), field: 'memory_pct' },
      memoryTotalMb: { type: DataTypes.INTEGER.UNSIGNED, field: 'memory_total_mb' },
      diskPct: { type: DataTypes.DECIMAL(5, 2), field: 'disk_pct' },
      diskTotalGb: { type: DataTypes.DECIMAL(10, 2), field: 'disk_total_gb' },
      load1: { type: DataTypes.DECIMAL(7, 2), field: 'load_1' },
      load5: { type: DataTypes.DECIMAL(7, 2), field: 'load_5' },
      load15: { type: DataTypes.DECIMAL(7, 2), field: 'load_15' },
      uptimeSeconds: { type: DataTypes.INTEGER.UNSIGNED, field: 'uptime_seconds' },
    },
    { tableName: 'server_metrics', timestamps: false }
  );
