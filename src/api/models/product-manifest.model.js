'use strict';

const { MANIFEST_SOURCES } = require('../../constants/products');

/** Manifiesto recibido de un producto (validado y normalizado). Nunca se modifica. */
module.exports = (sequelize, DataTypes) => {
  const ProductManifest = sequelize.define(
    'ProductManifest',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      productId: { type: DataTypes.UUID, allowNull: false, field: 'product_id' },
      manifestVersion: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false, field: 'manifest_version' },
      productVersion: { type: DataTypes.STRING(40), allowNull: false, field: 'product_version' },
      hash: { type: DataTypes.CHAR(64), allowNull: false },
      trialDays: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: false, field: 'trial_days' },
      content: { type: DataTypes.JSON, allowNull: false },
      source: { type: DataTypes.ENUM(...MANIFEST_SOURCES), allowNull: false },
      uploadedByUserId: { type: DataTypes.UUID, field: 'uploaded_by_user_id' },
      receivedAt: { type: DataTypes.DATE(3), allowNull: false, defaultValue: DataTypes.NOW, field: 'received_at' },
    },
    { tableName: 'product_manifests' }
  );

  ProductManifest.associate = (models) => {
    ProductManifest.belongsTo(models.Product, { foreignKey: 'productId', as: 'product' });
    ProductManifest.belongsTo(models.User, { foreignKey: 'uploadedByUserId', as: 'uploadedBy' });
  };

  return ProductManifest;
};
