'use strict';

/**
 * Preferencias de notificación y canal de correo (Fase 29, tarea 29.3).
 *
 * - `notification_preferences`: qué tipos de aviso recibe cada usuario y por
 *   qué canal. Solo se guardan los que el usuario cambió; sin fila valen los
 *   valores por defecto del catálogo (constants/notifications.js).
 * - `email_deliveries`: bandeja de salida del correo. Se crean en la misma
 *   transacción que el aviso y se envían después, con reintentos:
 *   `pending` → `sent` o `failed` (agotados o rechazo definitivo del SMTP).
 *   Con `dedupe_key`, un usuario recibe ese correo una sola vez.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const timestamps = {
      created_at: { type: Sequelize.DATE(3), allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP(3)') },
      updated_at: { type: Sequelize.DATE(3), allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP(3)') },
    };
    const companyFk = { type: Sequelize.UUID, allowNull: false, references: { model: 'companies', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'RESTRICT' };
    const userFk = { type: Sequelize.UUID, allowNull: false, references: { model: 'users', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'CASCADE' };

    await queryInterface.createTable('notification_preferences', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: companyFk,
      user_id: userFk,
      type: { type: Sequelize.STRING(40), allowNull: false },
      in_app: { type: Sequelize.BOOLEAN, allowNull: false },
      email: { type: Sequelize.BOOLEAN, allowNull: false },
      ...timestamps,
    });
    try {
      await queryInterface.addIndex('notification_preferences', ['user_id', 'type'], { name: 'notification_preferences_user_type_uq', unique: true });

      await queryInterface.createTable('email_deliveries', {
        id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
        company_id: companyFk,
        user_id: userFk,
        notification_type: { type: Sequelize.STRING(40), allowNull: false },
        to_email: { type: Sequelize.STRING(190), allowNull: false },
        subject: { type: Sequelize.STRING(200), allowNull: false },
        body_text: { type: Sequelize.TEXT, allowNull: false },
        link_url: { type: Sequelize.STRING(500), allowNull: true },
        dedupe_key: { type: Sequelize.STRING(150), allowNull: true },
        status: { type: Sequelize.ENUM('pending', 'sent', 'failed'), allowNull: false, defaultValue: 'pending' },
        attempts: { type: Sequelize.TINYINT.UNSIGNED, allowNull: false, defaultValue: 0 },
        next_attempt_at: { type: Sequelize.DATE(3), allowNull: true },
        last_attempt_at: { type: Sequelize.DATE(3), allowNull: true },
        last_error: { type: Sequelize.STRING(300), allowNull: true },
        message_id: { type: Sequelize.STRING(250), allowNull: true },
        sent_at: { type: Sequelize.DATE(3), allowNull: true },
        ...timestamps,
      });
      await queryInterface.addIndex('email_deliveries', ['status', 'next_attempt_at'], { name: 'email_deliveries_pending_idx' });
      await queryInterface.addIndex('email_deliveries', ['user_id', 'dedupe_key'], { name: 'email_deliveries_dedupe_uq', unique: true });
      await queryInterface.addIndex('email_deliveries', ['company_id', 'created_at'], { name: 'email_deliveries_company_idx' });
    } catch (error) {
      await queryInterface.sequelize.query('DROP TABLE IF EXISTS email_deliveries');
      await queryInterface.sequelize.query('DROP TABLE IF EXISTS notification_preferences');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query('DROP TABLE IF EXISTS email_deliveries');
    await queryInterface.sequelize.query('DROP TABLE IF EXISTS notification_preferences');
  },
};
