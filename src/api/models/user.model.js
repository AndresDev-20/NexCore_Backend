'use strict';

/**
 * Usuario.
 * - password_hash NUNCA se devuelve por defecto (defaultScope). Para validar
 *   la contraseña en el login se usa el scope 'withPassword'.
 * - Borrado lógico (paranoid): deleted_at.
 */
module.exports = (sequelize, DataTypes) => {
  const User = sequelize.define(
    'User',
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
      fullName: {
        type: DataTypes.STRING(120),
        allowNull: false,
        field: 'full_name',
        validate: { notEmpty: true, len: [2, 120] },
      },
      username: {
        type: DataTypes.STRING(50),
        allowNull: false,
        unique: true,
        validate: { is: /^[a-z0-9._-]{3,50}$/ },
        set(value) {
          this.setDataValue('username', String(value).trim().toLowerCase());
        },
      },
      email: {
        type: DataTypes.STRING(160),
        allowNull: true,
        unique: true,
        validate: { isEmail: true },
        set(value) {
          this.setDataValue('email', value ? String(value).trim().toLowerCase() : null);
        },
      },
      passwordHash: {
        type: DataTypes.STRING(100),
        allowNull: false,
        field: 'password_hash',
      },
      status: {
        type: DataTypes.ENUM('active', 'inactive'),
        allowNull: false,
        defaultValue: 'active',
      },
      mustChangePassword: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
        field: 'must_change_password',
      },
      failedLoginAttempts: {
        type: DataTypes.SMALLINT.UNSIGNED,
        allowNull: false,
        defaultValue: 0,
        field: 'failed_login_attempts',
      },
      lockedUntil: { type: DataTypes.DATE, field: 'locked_until' },
      lastLoginAt: { type: DataTypes.DATE, field: 'last_login_at' },
      passwordChangedAt: { type: DataTypes.DATE, field: 'password_changed_at' },
    },
    {
      tableName: 'users',
      paranoid: true,
      defaultScope: {
        attributes: { exclude: ['passwordHash'] },
      },
      scopes: {
        withPassword: { attributes: { include: ['passwordHash'] } },
      },
    }
  );

  User.associate = (models) => {
    User.belongsTo(models.Company, { foreignKey: 'companyId', as: 'company' });
    User.belongsToMany(models.Role, {
      through: models.UserRole,
      foreignKey: 'userId',
      otherKey: 'roleId',
      as: 'roles',
    });
  };

  /** Seguridad extra: aunque alguien incluya el hash por error, nunca sale en JSON. */
  User.prototype.toJSON = function toJSON() {
    const values = { ...this.get() };
    delete values.passwordHash;
    return values;
  };

  return User;
};
