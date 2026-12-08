'use strict';

/**
 * Notificaciones internas (Fase 21, tarea 21.4): una fila por destinatario.
 * - link_type + link_id: a qué registro lleva (tarea, evento, cuenta…).
 * - dedupe_key: los recordatorios automáticos llevan una clave única por
 *   usuario, así correr el proceso varias veces no repite avisos.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('notifications', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: { type: Sequelize.UUID, allowNull: false, references: { model: 'companies', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'RESTRICT' },
      user_id: { type: Sequelize.UUID, allowNull: false, references: { model: 'users', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'CASCADE' },
      type: { type: Sequelize.STRING(40), allowNull: false },
      title: { type: Sequelize.STRING(200), allowNull: false },
      body: { type: Sequelize.STRING(500), allowNull: true },
      link_type: { type: Sequelize.STRING(30), allowNull: true },
      link_id: { type: Sequelize.UUID, allowNull: true },
      dedupe_key: { type: Sequelize.STRING(150), allowNull: true },
      actor_user_id: { type: Sequelize.UUID, allowNull: true, references: { model: 'users', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'SET NULL' },
      read_at: { type: Sequelize.DATE, allowNull: true },
      created_at: { type: Sequelize.DATE(3), allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP(3)') },
      updated_at: { type: Sequelize.DATE(3), allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP(3)') },
    });
    try {
      await queryInterface.addIndex('notifications', ['user_id', 'read_at', 'created_at'], { name: 'notifications_inbox_idx' });
      await queryInterface.addIndex('notifications', ['user_id', 'dedupe_key'], { unique: true, name: 'notifications_dedupe_unique' });
    } catch (error) {
      await queryInterface.dropTable('notifications');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('notifications');
  },
};
