'use strict';

/** Resumen por hora de las métricas de un servidor (Fase 29; 13 meses). */
module.exports = (sequelize, DataTypes) =>
  sequelize.define(
    'ServerMetricHourly',
    {
      serverId: { type: DataTypes.UUID, primaryKey: true, field: 'server_id' },
      hour: { type: DataTypes.DATE, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      samples: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: false },
      cpuAvg: { type: DataTypes.DECIMAL(5, 2), field: 'cpu_avg' },
      cpuMax: { type: DataTypes.DECIMAL(5, 2), field: 'cpu_max' },
      memoryAvg: { type: DataTypes.DECIMAL(5, 2), field: 'memory_avg' },
      memoryMax: { type: DataTypes.DECIMAL(5, 2), field: 'memory_max' },
      diskMax: { type: DataTypes.DECIMAL(5, 2), field: 'disk_max' },
      loadAvg: { type: DataTypes.DECIMAL(7, 2), field: 'load_avg' },
    },
    { tableName: 'server_metrics_hourly', timestamps: false }
  );
