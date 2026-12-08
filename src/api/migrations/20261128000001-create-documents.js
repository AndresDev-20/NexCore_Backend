'use strict';

/**
 * Documentos (Fase 21, tarea 21.1).
 * - documents: el documento (título, categoría, descripción, archivado).
 * - document_files: sus versiones (1, 2, 3…); la vigente es la de mayor
 *   número. El archivo vive en el almacenamiento privado (storage_key) con su
 *   huella SHA-256; la base solo guarda los datos.
 */
const CATEGORIES = ['contract', 'quote', 'invoice', 'receipt', 'proposal', 'minutes', 'manual', 'technical', 'other'];

module.exports = {
  async up(queryInterface, Sequelize) {
    const company = () => ({ type: Sequelize.UUID, allowNull: false, references: { model: 'companies', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'RESTRICT' });
    const user = () => ({ type: Sequelize.UUID, allowNull: true, references: { model: 'users', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'SET NULL' });

    await queryInterface.createTable('documents', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: company(),
      title: { type: Sequelize.STRING(200), allowNull: false },
      category: { type: Sequelize.STRING(30), allowNull: false },
      description: { type: Sequelize.TEXT, allowNull: true },
      created_by_user_id: user(),
      archived_at: { type: Sequelize.DATE, allowNull: true },
      archived_by_user_id: user(),
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
    });

    try {
      await queryInterface.addIndex('documents', ['company_id', 'archived_at', 'created_at'], { name: 'documents_list_idx' });
      await queryInterface.addIndex('documents', ['company_id', 'category'], { name: 'documents_category_idx' });
      const list = CATEGORIES.map((c) => `'${c}'`).join(',');
      await queryInterface.sequelize.query(`ALTER TABLE documents ADD CONSTRAINT documents_category CHECK (category IN (${list}))`);

      await queryInterface.createTable('document_files', {
        id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
        company_id: company(),
        document_id: { type: Sequelize.UUID, allowNull: false, references: { model: 'documents', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'CASCADE' },
        version: { type: Sequelize.INTEGER.UNSIGNED, allowNull: false },
        original_name: { type: Sequelize.STRING(255), allowNull: false },
        extension: { type: Sequelize.STRING(10), allowNull: false },
        mime_type: { type: Sequelize.STRING(100), allowNull: false },
        size_bytes: { type: Sequelize.INTEGER.UNSIGNED, allowNull: false },
        sha256: { type: Sequelize.CHAR(64), allowNull: false },
        storage_key: { type: Sequelize.STRING(255), allowNull: false },
        note: { type: Sequelize.STRING(500), allowNull: true },
        uploaded_by_user_id: user(),
        created_at: { type: Sequelize.DATE(3), allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP(3)') },
        updated_at: { type: Sequelize.DATE(3), allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP(3)') },
      });
      await queryInterface.addIndex('document_files', ['document_id', 'version'], { unique: true, name: 'document_files_version_unique' });
      await queryInterface.addIndex('document_files', ['storage_key'], { unique: true, name: 'document_files_storage_key_unique' });
      await queryInterface.sequelize.query('ALTER TABLE document_files ADD CONSTRAINT document_files_values CHECK (version >= 1 AND size_bytes > 0)');
    } catch (error) {
      await queryInterface.dropTable('document_files').catch(() => {});
      await queryInterface.dropTable('documents');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('document_files');
    await queryInterface.dropTable('documents');
  },
};
