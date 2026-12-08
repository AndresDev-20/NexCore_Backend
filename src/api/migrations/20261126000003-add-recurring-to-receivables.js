'use strict';

/**
 * Cobros recurrentes (Fase 17, tarea 17.3): una cuenta por cobrar generada
 * por un servicio recurrente guarda el servicio y el período que cubre.
 *
 * - `recurring_service_id`, `period_start`, `period_end`: los tres o ninguno,
 *   y fin ≥ inicio (CHECK). La FK es RESTRICT/RESTRICT (MySQL no admite CHECK
 *   sobre columnas con FK en CASCADE).
 * - Único (`recurring_service_id`, `period_start`): un período nunca se cobra
 *   dos veces, aunque dos generaciones corran al mismo tiempo.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('receivables', 'recurring_service_id', {
      type: Sequelize.UUID,
      allowNull: true,
      after: 'project_id',
      references: { model: 'recurring_services', key: 'id' },
      onUpdate: 'RESTRICT',
      onDelete: 'RESTRICT',
    });
    try {
      await queryInterface.addColumn('receivables', 'period_start', { type: Sequelize.DATEONLY, allowNull: true, after: 'recurring_service_id' });
      await queryInterface.addColumn('receivables', 'period_end', { type: Sequelize.DATEONLY, allowNull: true, after: 'period_start' });
      await queryInterface.addConstraint('receivables', {
        fields: ['recurring_service_id', 'period_start'],
        type: 'unique',
        name: 'receivables_recurring_period_unique',
      });
      await queryInterface.sequelize.query(
        `ALTER TABLE receivables ADD CONSTRAINT receivables_recurring_period CHECK (
           (recurring_service_id IS NULL) = (period_start IS NULL) AND (recurring_service_id IS NULL) = (period_end IS NULL)
           AND (period_end IS NULL OR period_end >= period_start))`
      );
    } catch (error) {
      await queryInterface.removeColumn('receivables', 'period_end').catch(() => {});
      await queryInterface.removeColumn('receivables', 'period_start').catch(() => {});
      await queryInterface.removeColumn('receivables', 'recurring_service_id').catch(() => {});
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query('ALTER TABLE receivables DROP CHECK receivables_recurring_period');
    const [rows] = await queryInterface.sequelize.query(
      `SELECT CONSTRAINT_NAME AS name FROM information_schema.KEY_COLUMN_USAGE
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'receivables' AND COLUMN_NAME = 'recurring_service_id' AND REFERENCED_TABLE_NAME IS NOT NULL`
    );
    if (rows[0]) await queryInterface.removeConstraint('receivables', rows[0].name);
    await queryInterface.removeConstraint('receivables', 'receivables_recurring_period_unique');
    await queryInterface.removeColumn('receivables', 'period_end');
    await queryInterface.removeColumn('receivables', 'period_start');
    await queryInterface.removeColumn('receivables', 'recurring_service_id');
  },
};
