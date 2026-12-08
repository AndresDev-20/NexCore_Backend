'use strict';

/**
 * Orden exacto del registro de auditoría.
 *
 * created_at tenía precisión de segundos: varias acciones en el mismo segundo
 * salían en cualquier orden. Se agrega:
 * - created_at con milisegundos (DATETIME(3)).
 * - seq: consecutivo autoincremental que garantiza el orden de inserción
 *   incluso dentro del mismo milisegundo. Es el criterio de orden de la consulta.
 */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(
      'ALTER TABLE audit_logs MODIFY created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)'
    );
    await queryInterface.sequelize.query(
      'ALTER TABLE audit_logs ADD COLUMN seq BIGINT UNSIGNED NOT NULL AUTO_INCREMENT UNIQUE AFTER id'
    );
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query('ALTER TABLE audit_logs DROP COLUMN seq');
    await queryInterface.sequelize.query(
      'ALTER TABLE audit_logs MODIFY created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP'
    );
  },
};
