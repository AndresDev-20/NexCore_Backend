'use strict';

/** Pivote usuario ↔ rol. */
module.exports = (sequelize, DataTypes) => {
  const UserRole = sequelize.define(
    'UserRole',
    {
      userId: {
        type: DataTypes.UUID,
        primaryKey: true,
        field: 'user_id',
      },
      roleId: {
        type: DataTypes.UUID,
        primaryKey: true,
        field: 'role_id',
      },
    },
    { tableName: 'user_roles', updatedAt: false }
  );

  UserRole.associate = (models) => {
    UserRole.belongsTo(models.Role, { foreignKey: 'roleId', as: 'role' });
    UserRole.belongsTo(models.User, { foreignKey: 'userId', as: 'user' });
  };

  return UserRole;
};
