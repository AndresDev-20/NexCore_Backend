'use strict';

/** Versión del archivo de un documento (la vigente es la de mayor `version`). */
module.exports = (sequelize, DataTypes) => {
  const DocumentFile = sequelize.define(
    'DocumentFile',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      documentId: { type: DataTypes.UUID, allowNull: false, field: 'document_id' },
      version: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      originalName: { type: DataTypes.STRING(255), allowNull: false, field: 'original_name' },
      extension: { type: DataTypes.STRING(10), allowNull: false },
      mimeType: { type: DataTypes.STRING(100), allowNull: false, field: 'mime_type' },
      sizeBytes: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'size_bytes' },
      sha256: { type: DataTypes.CHAR(64), allowNull: false },
      storageKey: { type: DataTypes.STRING(255), allowNull: false, field: 'storage_key' },
      note: { type: DataTypes.STRING(500) },
      uploadedByUserId: { type: DataTypes.UUID, field: 'uploaded_by_user_id' },
      // Con milisegundos: dos versiones del mismo segundo conservan su orden.
      createdAt: { type: DataTypes.DATE(3), field: 'created_at' },
      updatedAt: { type: DataTypes.DATE(3), field: 'updated_at' },
    },
    { tableName: 'document_files' }
  );

  DocumentFile.associate = (models) => {
    DocumentFile.belongsTo(models.Document, { foreignKey: 'documentId', as: 'document' });
    DocumentFile.belongsTo(models.User, { foreignKey: 'uploadedByUserId', as: 'uploadedBy' });
  };

  return DocumentFile;
};
