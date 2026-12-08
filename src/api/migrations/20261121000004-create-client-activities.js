'use strict';

/**
 * Actividades comerciales (Fase 9, tarea 9.4): llamadas, reuniones, correos,
 * mensajes de WhatsApp y notas, siempre de un cliente y opcionalmente de una
 * oportunidad y un contacto.
 *
 * Una actividad es un seguimiento programado (scheduled_at, aún sin
 * completed_at) o el registro de algo que ya pasó (completed_at). Al menos
 * una de las dos fechas existe (CHECK). El estado (pendiente, vencida,
 * completada) se deriva de esas fechas; no se guarda.
 *
 * Si se elimina la oportunidad o el contacto, la actividad se conserva
 * (SET NULL): es parte del historial del cliente.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const userFk = {
      type: Sequelize.UUID,
      allowNull: true,
      references: { model: 'users', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'SET NULL',
    };

    await queryInterface.createTable('client_activities', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'companies', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      client_id: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'clients', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'RESTRICT',
      },
      opportunity_id: {
        type: Sequelize.UUID,
        allowNull: true,
        references: { model: 'opportunities', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
      contact_id: {
        type: Sequelize.UUID,
        allowNull: true,
        references: { model: 'client_contacts', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
      type: {
        type: Sequelize.ENUM('call', 'meeting', 'email', 'whatsapp', 'note'),
        allowNull: false,
      },
      subject: { type: Sequelize.STRING(160), allowNull: false },
      details: { type: Sequelize.STRING(2000), allowNull: true },
      outcome: { type: Sequelize.STRING(1000), allowNull: true },
      scheduled_at: { type: Sequelize.DATE, allowNull: true },
      completed_at: { type: Sequelize.DATE, allowNull: true },
      assigned_user_id: userFk,
      created_by_user_id: userFk,
      created_at: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
      },
      updated_at: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
      },
    });

    try {
      await queryInterface.addIndex('client_activities', ['company_id', 'client_id', 'completed_at'], {
        name: 'client_activities_company_client_idx',
      });
      // Agenda: pendientes por responsable ordenadas por fecha programada.
      await queryInterface.addIndex('client_activities', ['company_id', 'assigned_user_id', 'completed_at', 'scheduled_at'], {
        name: 'client_activities_agenda_idx',
      });
      await queryInterface.addIndex('client_activities', ['company_id', 'opportunity_id'], {
        name: 'client_activities_company_opportunity_idx',
      });
      await queryInterface.sequelize.query(
        'ALTER TABLE client_activities ADD CONSTRAINT client_activities_has_date CHECK (scheduled_at IS NOT NULL OR completed_at IS NOT NULL)'
      );
      await queryInterface.sequelize.query(
        "ALTER TABLE client_activities ADD CONSTRAINT client_activities_note_not_scheduled CHECK (type <> 'note' OR scheduled_at IS NULL)"
      );
    } catch (error) {
      // Los cambios de estructura en MySQL no son transaccionales: no dejar la tabla a medias.
      await queryInterface.dropTable('client_activities');
      throw error;
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('client_activities');
  },
};
