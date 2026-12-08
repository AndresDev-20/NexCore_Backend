'use strict';

/** URL que NexCore revisa por HTTP (Fase 29). */
module.exports = (sequelize, DataTypes) => {
  const MonitoredSite = sequelize.define(
    'MonitoredSite',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      name: { type: DataTypes.STRING(120), allowNull: false },
      url: { type: DataTypes.STRING(500), allowNull: false },
      projectId: { type: DataTypes.UUID, field: 'project_id' },
      serverId: { type: DataTypes.UUID, field: 'server_id' },
      isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true, field: 'is_active' },
      checkIntervalMinutes: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: false, defaultValue: 5, field: 'check_interval_minutes' },
      expectedStatus: { type: DataTypes.SMALLINT.UNSIGNED, field: 'expected_status' },
      status: { type: DataTypes.ENUM('unknown', 'up', 'down'), allowNull: false, defaultValue: 'unknown' },
      consecutiveFailures: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false, defaultValue: 0, field: 'consecutive_failures' },
      lastCheckedAt: { type: DataTypes.DATE(3), field: 'last_checked_at' },
      lastStatusCode: { type: DataTypes.SMALLINT.UNSIGNED, field: 'last_status_code' },
      lastResponseMs: { type: DataTypes.INTEGER.UNSIGNED, field: 'last_response_ms' },
      lastError: { type: DataTypes.STRING(300), field: 'last_error' },
      statusChangedAt: { type: DataTypes.DATE(3), field: 'status_changed_at' },
      nextCheckAt: { type: DataTypes.DATE(3), field: 'next_check_at' },
      createdAt: { type: DataTypes.DATE(3), field: 'created_at' },
      updatedAt: { type: DataTypes.DATE(3), field: 'updated_at' },
    },
    { tableName: 'monitored_sites' }
  );

  MonitoredSite.associate = (models) => {
    MonitoredSite.belongsTo(models.Project, { foreignKey: 'projectId', as: 'project' });
    MonitoredSite.belongsTo(models.Server, { foreignKey: 'serverId', as: 'server' });
  };

  return MonitoredSite;
};
