'use strict';

/**
 * Eventos del calendario (Fase 21, tarea 21.3): reuniones y recordatorios.
 * - De todo el día: start_date/end_date (fechas de calendario).
 * - Con hora: starts_at/ends_at (UTC).
 * - visibility: private (creador e invitados) o company (todos los que ven el calendario).
 * Invitados en calendar_event_attendees.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const fk = (table, onDelete, allowNull = true) => ({ type: Sequelize.UUID, allowNull, references: { model: table, key: 'id' }, onUpdate: 'CASCADE', onDelete });

    await queryInterface.createTable('calendar_events', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: fk('companies', 'RESTRICT', false),
      title: { type: Sequelize.STRING(200), allowNull: false },
      description: { type: Sequelize.TEXT, allowNull: true },
      type: { type: Sequelize.STRING(20), allowNull: false },
      visibility: { type: Sequelize.STRING(20), allowNull: false, defaultValue: 'private' },
      all_day: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      start_date: { type: Sequelize.DATEONLY, allowNull: true },
      end_date: { type: Sequelize.DATEONLY, allowNull: true },
      starts_at: { type: Sequelize.DATE, allowNull: true },
      ends_at: { type: Sequelize.DATE, allowNull: true },
      location: { type: Sequelize.STRING(200), allowNull: true },
      client_id: fk('clients', 'RESTRICT'),
      project_id: fk('projects', 'RESTRICT'),
      created_by_user_id: fk('users', 'RESTRICT', false),
      cancelled_at: { type: Sequelize.DATE, allowNull: true },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
    });

    try {
      await queryInterface.addIndex('calendar_events', ['company_id', 'start_date'], { name: 'calendar_events_day_idx' });
      await queryInterface.addIndex('calendar_events', ['company_id', 'starts_at'], { name: 'calendar_events_time_idx' });
      await queryInterface.addIndex('calendar_events', ['company_id', 'created_by_user_id'], { name: 'calendar_events_creator_idx' });
      const checks = {
        calendar_events_type: "type IN ('meeting','reminder','other')",
        calendar_events_visibility: "visibility IN ('private','company')",
        // Todo el día ⇔ fechas; con hora ⇔ instantes. El fin, si existe, no es anterior al inicio.
        calendar_events_when:
          '(all_day = 1 AND start_date IS NOT NULL AND starts_at IS NULL AND ends_at IS NULL AND (end_date IS NULL OR end_date >= start_date)) OR ' +
          '(all_day = 0 AND starts_at IS NOT NULL AND start_date IS NULL AND end_date IS NULL AND (ends_at IS NULL OR ends_at >= starts_at))',
      };
      for (const [name, condition] of Object.entries(checks)) {
        await queryInterface.sequelize.query(`ALTER TABLE calendar_events ADD CONSTRAINT ${name} CHECK (${condition})`);
      }

      await queryInterface.createTable('calendar_event_attendees', {
        id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
        company_id: fk('companies', 'RESTRICT', false),
        event_id: fk('calendar_events', 'CASCADE', false),
        user_id: fk('users', 'RESTRICT', false),
        created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
        updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      });
      await queryInterface.addIndex('calendar_event_attendees', ['event_id', 'user_id'], { unique: true, name: 'calendar_attendees_unique' });
      await queryInterface.addIndex('calendar_event_attendees', ['company_id', 'user_id'], { name: 'calendar_attendees_user_idx' });
    } catch (error) {
      await queryInterface.dropTable('calendar_event_attendees').catch(() => {});
      await queryInterface.dropTable('calendar_events');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('calendar_event_attendees');
    await queryInterface.dropTable('calendar_events');
  },
};
