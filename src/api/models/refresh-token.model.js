'use strict';

/** Sesión de un usuario (refresh token). Solo guarda el hash del token. */
module.exports = (sequelize, DataTypes) => {
  const RefreshToken = sequelize.define(
    'RefreshToken',
    {
      id: {
        type: DataTypes.UUID,
        defaultValue: DataTypes.UUIDV4,
        primaryKey: true,
      },
      userId: { type: DataTypes.UUID, allowNull: false, field: 'user_id' },
      familyId: { type: DataTypes.UUID, allowNull: false, field: 'family_id' },
      tokenHash: { type: DataTypes.CHAR(64), allowNull: false, unique: true, field: 'token_hash' },
      expiresAt: { type: DataTypes.DATE, allowNull: false, field: 'expires_at' },
      revokedAt: { type: DataTypes.DATE, field: 'revoked_at' },
      revokedReason: { type: DataTypes.STRING(40), field: 'revoked_reason' },
      replacedById: { type: DataTypes.UUID, field: 'replaced_by_id' },
      createdByIp: { type: DataTypes.STRING(45), field: 'created_by_ip' },
      userAgent: { type: DataTypes.STRING(255), field: 'user_agent' },
    },
    { tableName: 'refresh_tokens', updatedAt: false }
  );

  RefreshToken.associate = (models) => {
    RefreshToken.belongsTo(models.User, { foreignKey: 'userId', as: 'user' });
  };

  return RefreshToken;
};
