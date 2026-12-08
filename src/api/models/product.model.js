'use strict';

const { PRODUCT_STATUSES } = require('../../constants/products');

/** Producto de Nexoon (NexPOS, NexCita…) que se licencia a los clientes. */
module.exports = (sequelize, DataTypes) => {
  const Product = sequelize.define(
    'Product',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      code: { type: DataTypes.STRING(40), allowNull: false },
      name: { type: DataTypes.STRING(120), allowNull: false },
      description: { type: DataTypes.STRING(1000) },
      projectId: { type: DataTypes.UUID, field: 'project_id' },
      status: { type: DataTypes.ENUM(...PRODUCT_STATUSES), allowNull: false, defaultValue: 'active' },
      retiredOn: { type: DataTypes.DATEONLY, field: 'retired_on' },
      currentManifestId: { type: DataTypes.UUID, field: 'current_manifest_id' },
    },
    { tableName: 'products' }
  );

  Product.associate = (models) => {
    Product.belongsTo(models.Project, { foreignKey: 'projectId', as: 'project' });
    Product.belongsTo(models.ProductManifest, { foreignKey: 'currentManifestId', as: 'currentManifest', constraints: false });
    Product.hasMany(models.ProductManifest, { foreignKey: 'productId', as: 'manifests' });
    Product.hasMany(models.ProductPlan, { foreignKey: 'productId', as: 'plans' });
  };

  return Product;
};
