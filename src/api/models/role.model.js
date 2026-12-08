'use strict';

/** Rol de una empresa. Agrupa permisos y se asigna a usuarios. */
module.exports = (sequelize, DataTypes) => {
  const Role = sequelize.define(
    'Role',
    {
      id: {
        type: DataTypes.UUID,
        defaultValue: DataTypes.UUIDV4,
        primaryKey: true,
      },
      companyId: {
        type: DataTypes.UUID,
        allowNull: false,
        field: 'company_id',
      },
      slug: {
        type: DataTypes.STRING(50),
        allowNull: false,
        validate: { is: /^[a-z0-9_]+$/ },
      },
      name: {
        type: DataTypes.STRING(80),
        allowNull: false,
        validate: { notEmpty: true },
      },
      description: { type: DataTypes.STRING(255) },
      isSystem: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
        field: 'is_system',
      },
    },
    {
      tableName: 'roles',
      indexes: [{ unique: true, fields: ['company_id', 'slug'], name: 'roles_company_slug_unique' }],
    }
  );

  Role.associate = (models) => {
    Role.belongsTo(models.Company, { foreignKey: 'companyId', as: 'company' });
    Role.belongsToMany(models.Permission, {
      through: models.RolePermission,
      foreignKey: 'roleId',
      otherKey: 'permissionId',
      as: 'permissions',
    });
    Role.belongsToMany(models.User, {
      through: models.UserRole,
      foreignKey: 'roleId',
      otherKey: 'userId',
      as: 'users',
    });
  };

  return Role;
};
