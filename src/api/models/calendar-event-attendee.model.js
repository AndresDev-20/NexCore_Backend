'use strict';

/** Invitado (usuario) a un evento del calendario. */
module.exports = (sequelize, DataTypes) => {
  const CalendarEventAttendee = sequelize.define(
    'CalendarEventAttendee',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      eventId: { type: DataTypes.UUID, allowNull: false, field: 'event_id' },
      userId: { type: DataTypes.UUID, allowNull: false, field: 'user_id' },
    },
    { tableName: 'calendar_event_attendees' }
  );

  CalendarEventAttendee.associate = (models) => {
    CalendarEventAttendee.belongsTo(models.CalendarEvent, { foreignKey: 'eventId', as: 'event' });
    CalendarEventAttendee.belongsTo(models.User, { foreignKey: 'userId', as: 'user' });
  };

  return CalendarEventAttendee;
};
