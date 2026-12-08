'use strict';

/** Agente de monitoreo de un servidor: credencial, umbrales y estado (Fase 29). */
module.exports = (sequelize, DataTypes) => {
  const ServerMonitor = sequelize.define(
    'ServerMonitor',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      serverId: { type: DataTypes.UUID, allowNull: false, field: 'server_id' },
      isEnabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true, field: 'is_enabled' },
      secretHash: { type: DataTypes.CHAR(64), allowNull: false, field: 'secret_hash' },
      secretHint: { type: DataTypes.CHAR(4), allowNull: false, field: 'secret_hint' },
      secretRotatedAt: { type: DataTypes.DATE(3), allowNull: false, field: 'secret_rotated_at' },
      cpuAlertPct: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false, defaultValue: 90, field: 'cpu_alert_pct' },
      memoryAlertPct: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false, defaultValue: 90, field: 'memory_alert_pct' },
      diskAlertPct: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false, defaultValue: 85, field: 'disk_alert_pct' },
      status: { type: DataTypes.ENUM('waiting', 'reporting', 'silent'), allowNull: false, defaultValue: 'waiting' },
      statusChangedAt: { type: DataTypes.DATE(3), field: 'status_changed_at' },
      lastReportAt: { type: DataTypes.DATE(3), field: 'last_report_at' },
      lastReportIp: { type: DataTypes.STRING(45), field: 'last_report_ip' },
      agentVersion: { type: DataTypes.STRING(20), field: 'agent_version' },
      reportedHostname: { type: DataTypes.STRING(253), field: 'reported_hostname' },
      alertState: { type: DataTypes.JSON, field: 'alert_state' },
      createdAt: { type: DataTypes.DATE(3), field: 'created_at' },
      updatedAt: { type: DataTypes.DATE(3), field: 'updated_at' },
    },
    { tableName: 'server_monitors' }
  );

  ServerMonitor.associate = (models) => {
    ServerMonitor.belongsTo(models.Server, { foreignKey: 'serverId', as: 'server' });
  };

  return ServerMonitor;
};
