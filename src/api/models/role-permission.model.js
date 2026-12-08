'use strict';

/** Pivote rol ↔ permiso. */
module.exports = (sequelize, DataTypes) => {
  const RolePermission = sequelize.define(
    'RolePermission',
    {
      roleId: {
        type: DataTypes.UUID,
        primaryKey: true,
        field: 'role_id',
      },
      permissionId: {
        type: DataTypes.UUID,
        primaryKey: true,
        field: 'permission_id',
      },
    },
    { tableName: 'role_permissions', updatedAt: false }
  );

  return RolePermission;
};
