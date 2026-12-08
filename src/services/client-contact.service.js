'use strict';

/**
 * Contactos de los clientes (Fase 9, tarea 9.2).
 *
 * Reglas:
 * - Cada cliente tiene como máximo un contacto principal (también lo garantiza
 *   la base). El primer contacto de un cliente queda como principal.
 * - Marcar otro como principal desmarca al anterior en la misma transacción.
 *   El principal no se desmarca directamente: se elige otro.
 * - Al eliminar el principal, pasa a serlo el contacto más antiguo que quede.
 * - Un cliente archivado no admite cambios en sus contactos.
 * - Los contactos sí se pueden eliminar (no son registros financieros); queda
 *   constancia en la auditoría con todos sus datos.
 */
const AppError = require('../utils/AppError');
const { sequelize, Client, ClientContact } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const audit = require('./audit.service');

const FIELDS = ['fullName', 'jobTitle', 'email', 'phone', 'isPrimary', 'notes'];

function serialize(contact) {
  return {
    id: contact.id,
    clientId: contact.clientId,
    fullName: contact.fullName,
    jobTitle: contact.jobTitle,
    email: contact.email,
    phone: contact.phone,
    isPrimary: contact.isPrimary,
    notes: contact.notes,
    createdAt: contact.createdAt,
    updatedAt: contact.updatedAt,
  };
}

const snapshot = (contact) => ({
  clientId: contact.clientId,
  ...Object.fromEntries(FIELDS.map((field) => [field, contact[field] ?? null])),
});

/** Bloquea el cliente (serializa los cambios de principal) y exige que no esté archivado. */
async function lockEditableClient(companyId, clientId, transaction) {
  const client = await findInCompany(Client, companyId, clientId, {
    lock: transaction.LOCK.UPDATE,
    transaction,
    notFoundMessage: 'Cliente no encontrado',
  });
  if (client.archivedAt) {
    throw AppError.conflict('El cliente está archivado: desarchívalo antes de modificar sus contactos');
  }
  return client;
}

async function findContact(companyId, id, transaction) {
  return findInCompany(ClientContact, companyId, id, {
    transaction,
    notFoundMessage: 'Contacto no encontrado',
  });
}

/** Desmarca al principal actual del cliente (dejando constancia en la auditoría). */
async function clearPrimary(companyId, clientId, exceptId, actor, transaction) {
  const current = await ClientContact.findOne({
    where: tenantWhere(companyId, { clientId, isPrimary: true }),
    transaction,
  });
  if (!current || current.id === exceptId) return;
  await current.update({ isPrimary: false }, { transaction });
  await audit.record(
    {
      ...actor,
      action: 'client_contact.updated',
      entityType: 'client_contact',
      entityId: current.id,
      oldValues: { isPrimary: true },
      newValues: { isPrimary: false },
    },
    transaction
  );
}

/* ------------------------------------------------------------------ */

async function listByClient(companyId, clientId) {
  await findInCompany(Client, companyId, clientId, { notFoundMessage: 'Cliente no encontrado' });
  const contacts = await ClientContact.findAll({
    where: tenantWhere(companyId, { clientId }),
    order: [['isPrimary', 'DESC'], ['fullName', 'ASC']],
  });
  return contacts.map(serialize);
}

async function create(companyId, clientId, data, actor) {
  return sequelize.transaction(async (transaction) => {
    await lockEditableClient(companyId, clientId, transaction);

    const hasContacts = (await ClientContact.count({ where: tenantWhere(companyId, { clientId }), transaction })) > 0;
    const isPrimary = !hasContacts || data.isPrimary === true;
    if (isPrimary && hasContacts) await clearPrimary(companyId, clientId, null, actor, transaction);

    const values = Object.fromEntries(FIELDS.map((field) => [field, data[field] ?? null]));
    const contact = await ClientContact.create({ companyId, clientId, ...values, isPrimary }, { transaction });

    await audit.record(
      {
        ...actor,
        action: 'client_contact.created',
        entityType: 'client_contact',
        entityId: contact.id,
        newValues: snapshot(contact),
      },
      transaction
    );
    return serialize(contact);
  });
}

async function update(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const found = await findContact(companyId, id, transaction);
    await lockEditableClient(companyId, found.clientId, transaction);
    // Releer con bloqueo ya con el cliente bloqueado (otro cambio pudo tocar el principal).
    const contact = await ClientContact.findByPk(found.id, { lock: transaction.LOCK.UPDATE, transaction });

    const before = snapshot(contact);
    const changes = Object.fromEntries(
      FIELDS.filter((field) => data[field] !== undefined).map((field) => [field, data[field] ?? null])
    );

    if (changes.isPrimary === false && before.isPrimary) {
      throw AppError.validation([
        { field: 'isPrimary', location: 'body', message: 'Para cambiar el contacto principal, marca otro como principal' },
      ]);
    }
    if (changes.isPrimary === true && !before.isPrimary) {
      await clearPrimary(companyId, contact.clientId, contact.id, actor, transaction);
    }

    const merged = { ...before, ...changes };
    const diff = audit.diffValues(before, merged, Object.keys(changes));
    if (diff) {
      await contact.update(changes, { transaction });
      await audit.record(
        { ...actor, action: 'client_contact.updated', entityType: 'client_contact', entityId: contact.id, ...diff },
        transaction
      );
    }
    return serialize(contact);
  });
}

async function remove(companyId, id, actor) {
  return sequelize.transaction(async (transaction) => {
    const found = await findContact(companyId, id, transaction);
    await lockEditableClient(companyId, found.clientId, transaction);
    const contact = await ClientContact.findByPk(found.id, { lock: transaction.LOCK.UPDATE, transaction });

    const oldValues = snapshot(contact);
    await contact.destroy({ transaction });

    let promoted = null;
    if (oldValues.isPrimary) {
      promoted = await ClientContact.findOne({
        where: tenantWhere(companyId, { clientId: contact.clientId }),
        order: [['createdAt', 'ASC'], ['id', 'ASC']],
        transaction,
      });
      if (promoted) {
        await promoted.update({ isPrimary: true }, { transaction });
        await audit.record(
          {
            ...actor,
            action: 'client_contact.updated',
            entityType: 'client_contact',
            entityId: promoted.id,
            oldValues: { isPrimary: false },
            newValues: { isPrimary: true },
          },
          transaction
        );
      }
    }

    await audit.record(
      { ...actor, action: 'client_contact.deleted', entityType: 'client_contact', entityId: contact.id, oldValues },
      transaction
    );
    return { deleted: true, newPrimaryContactId: promoted?.id ?? null };
  });
}

module.exports = { listByClient, create, update, remove, serialize };
