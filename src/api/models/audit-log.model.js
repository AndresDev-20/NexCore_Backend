'use strict';

/** Registro de auditoría (solo inserción). Lo escribe services/audit.service.js. */
module.exports = (sequelize, DataTypes) => {
  const AuditLog = sequelize.define(
    'AuditLog',
    {
      id: {
        type: DataTypes.UUID,
        defaultValue: DataTypes.UUIDV4,
        primaryKey: true,
      },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      userId: { type: DataTypes.UUID, field: 'user_id' },
      action: { type: DataTypes.STRING(60), allowNull: false },
      entityType: { type: DataTypes.STRING(60), allowNull: false, field: 'entity_type' },
      entityId: { type: DataTypes.STRING(36), field: 'entity_id' },
      oldValues: { type: DataTypes.JSON, field: 'old_values' },
      newValues: { type: DataTypes.JSON, field: 'new_values' },
      ip: { type: DataTypes.STRING(45) },
      userAgent: { type: DataTypes.STRING(255), field: 'user_agent' },
      // Milisegundos: varias acciones pueden ocurrir en el mismo segundo.
      createdAt: { type: DataTypes.DATE(3), field: 'created_at' },
      // `seq` (consecutivo autoincremental) lo asigna MySQL y no se declara aquí:
      // solo se usa para ordenar en audit.service.js.
    },
    { tableName: 'audit_logs', updatedAt: false }
  );

  AuditLog.associate = (models) => {
    AuditLog.belongsTo(models.User, { foreignKey: 'userId', as: 'user' });
  };

  return AuditLog;
};
