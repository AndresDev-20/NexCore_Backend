'use strict';

/** Categoría de ingreso o gasto (máximo dos niveles: categoría y subcategoría). */
module.exports = (sequelize, DataTypes) => {
  const Category = sequelize.define(
    'Category',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      type: { type: DataTypes.ENUM('income', 'expense', 'personal'), allowNull: false },
      parentId: { type: DataTypes.UUID, field: 'parent_id' },
      name: {
        type: DataTypes.STRING(80),
        allowNull: false,
        validate: { notEmpty: true, len: [2, 80] },
      },
      description: { type: DataTypes.STRING(255) },
      isSystem: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'is_system' },
      isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true, field: 'is_active' },
      sortOrder: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: false, defaultValue: 0, field: 'sort_order' },
    },
    // parent_key es una columna generada por MySQL: el modelo no la escribe.
    { tableName: 'categories' }
  );

  Category.associate = (models) => {
    Category.belongsTo(Category, { foreignKey: 'parentId', as: 'parent' });
    Category.hasMany(Category, { foreignKey: 'parentId', as: 'children' });
  };

  return Category;
};
