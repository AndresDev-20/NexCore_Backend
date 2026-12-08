'use strict';

const { LICENSE_EVENTS, LICENSE_STATUSES, PLAN_CODES } = require('../../constants/products');

/** Historial de una licencia (nunca se modifica). Sin updated_at. */
module.exports = (sequelize, DataTypes) => {
  const LicenseEvent = sequelize.define(
    'LicenseEvent',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      licenseId: { type: DataTypes.UUID, allowNull: false, field: 'license_id' },
      event: { type: DataTypes.ENUM(...LICENSE_EVENTS), allowNull: false },
      fromStatus: { type: DataTypes.ENUM(...LICENSE_STATUSES), field: 'from_status' },
      toStatus: { type: DataTypes.ENUM(...LICENSE_STATUSES), allowNull: false, field: 'to_status' },
      fromPlan: { type: DataTypes.ENUM(...PLAN_CODES), field: 'from_plan' },
      toPlan: { type: DataTypes.ENUM(...PLAN_CODES), allowNull: false, field: 'to_plan' },
      reason: { type: DataTypes.STRING(500) },
      details: { type: DataTypes.JSON },
      userId: { type: DataTypes.UUID, field: 'user_id' },
      occurredAt: { type: DataTypes.DATE(3), allowNull: false, defaultValue: DataTypes.NOW, field: 'occurred_at' },
    },
    { tableName: 'license_events', timestamps: false }
  );

  LicenseEvent.associate = (models) => {
    LicenseEvent.belongsTo(models.License, { foreignKey: 'licenseId', as: 'license' });
    LicenseEvent.belongsTo(models.User, { foreignKey: 'userId', as: 'user' });
  };

  return LicenseEvent;
};
