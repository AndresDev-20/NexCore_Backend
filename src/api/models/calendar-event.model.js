'use strict';

/** Evento del calendario: reunión, recordatorio u otro (Fase 21). */
module.exports = (sequelize, DataTypes) => {
  const CalendarEvent = sequelize.define(
    'CalendarEvent',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      companyId: { type: DataTypes.UUID, allowNull: false, field: 'company_id' },
      title: { type: DataTypes.STRING(200), allowNull: false },
      description: { type: DataTypes.TEXT },
      type: { type: DataTypes.STRING(20), allowNull: false },
      visibility: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'private' },
      allDay: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'all_day' },
      startDate: { type: DataTypes.DATEONLY, field: 'start_date' },
      endDate: { type: DataTypes.DATEONLY, field: 'end_date' },
      startsAt: { type: DataTypes.DATE, field: 'starts_at' },
      endsAt: { type: DataTypes.DATE, field: 'ends_at' },
      location: { type: DataTypes.STRING(200) },
      clientId: { type: DataTypes.UUID, field: 'client_id' },
      projectId: { type: DataTypes.UUID, field: 'project_id' },
      createdByUserId: { type: DataTypes.UUID, allowNull: false, field: 'created_by_user_id' },
      cancelledAt: { type: DataTypes.DATE, field: 'cancelled_at' },
    },
    { tableName: 'calendar_events' }
  );

  CalendarEvent.associate = (models) => {
    CalendarEvent.belongsTo(models.User, { foreignKey: 'createdByUserId', as: 'createdBy' });
    CalendarEvent.belongsTo(models.Client, { foreignKey: 'clientId', as: 'client' });
    CalendarEvent.belongsTo(models.Project, { foreignKey: 'projectId', as: 'project' });
    CalendarEvent.hasMany(models.CalendarEventAttendee, { foreignKey: 'eventId', as: 'attendees' });
  };

  return CalendarEvent;
};
