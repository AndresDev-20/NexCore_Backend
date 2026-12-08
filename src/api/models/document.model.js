'use strict';

/** Documento (Fase 21): sus versiones están en DocumentFile. */
module.exports = (sequelize, DataTypes) => {
  const Document = sequelize.define(
    'Document',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      title: { type: DataTypes.STRING(200), allowNull: false },
      category: { type: DataTypes.STRING(30), allowNull: false },
      description: { type: DataTypes.TEXT },
      createdByUserId: { type: DataTypes.UUID, field: 'created_by_user_id' },
      archivedAt: { type: DataTypes.DATE, field: 'archived_at' },
      archivedByUserId: { type: DataTypes.UUID, field: 'archived_by_user_id' },
      // Vínculos (21.2): todos opcionales; varios a la vez.
      clientId: { type: DataTypes.UUID, field: 'client_id' },
      projectId: { type: DataTypes.UUID, field: 'project_id' },
      contractId: { type: DataTypes.UUID, field: 'contract_id' },
      receivableId: { type: DataTypes.UUID, field: 'receivable_id' },
      payableId: { type: DataTypes.UUID, field: 'payable_id' },
      paymentId: { type: DataTypes.UUID, field: 'payment_id' },
      taskId: { type: DataTypes.UUID, field: 'task_id' },
    },
    { tableName: 'documents' }
  );

  Document.associate = (models) => {
    Document.hasMany(models.DocumentFile, { foreignKey: 'documentId', as: 'files' });
    Document.belongsTo(models.User, { foreignKey: 'createdByUserId', as: 'createdBy' });
    Document.belongsTo(models.Client, { foreignKey: 'clientId', as: 'client' });
    Document.belongsTo(models.Project, { foreignKey: 'projectId', as: 'project' });
    Document.belongsTo(models.Contract, { foreignKey: 'contractId', as: 'contract' });
    Document.belongsTo(models.Receivable, { foreignKey: 'receivableId', as: 'receivable' });
    Document.belongsTo(models.Payable, { foreignKey: 'payableId', as: 'payable' });
    Document.belongsTo(models.Payment, { foreignKey: 'paymentId', as: 'payment' });
    Document.belongsTo(models.Task, { foreignKey: 'taskId', as: 'task' });
  };

  return Document;
};
