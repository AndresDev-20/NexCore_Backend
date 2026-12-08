'use strict';

/**
 * Clientes y prospectos (Fase 9, tarea 9.1).
 *
 * Reglas:
 * - Un prospecto es un cliente con status 'prospect'. Al pasar a 'client' se
 *   guarda la fecha (became_client_at, zona horaria de la empresa). Un cliente
 *   no vuelve a ser prospecto: si deja de comprar pasa a 'inactive'.
 * - Tipo y número de identificación van juntos y no se repiten en la empresa.
 *   Con NIT, el dígito de verificación es obligatorio y debe ser correcto.
 * - El responsable comercial debe ser un usuario activo de la empresa.
 * - No se borran: se archivan. Un cliente archivado no se edita hasta
 *   desarchivarlo, y no se archiva si tiene oportunidades abiertas.
 * - Todo cambio queda en auditoría, en la misma transacción.
 */
const { Op, UniqueConstraintError } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, Client, ClientContact, Company, Opportunity, User } = require('../api/models');
const { OPEN_STAGES } = require('../constants/clients');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { todayIn } = require('../utils/dates');
const { assertTaxId } = require('../utils/tax-id');
const audit = require('./audit.service');
const contactService = require('./client-contact.service');

const FIELDS = [
  'type', 'name', 'tradeName', 'taxIdType', 'taxId', 'taxIdDv', 'countryCode', 'city', 'address',
  'email', 'phone', 'website', 'status', 'source', 'ownerUserId', 'becameClientAt', 'notes',
];

const SORT_FIELDS = { name: 'name', createdAt: 'createdAt', becameClientAt: 'becameClientAt' };

const ownerInclude = {
  model: User,
  as: 'owner',
  attributes: ['id', 'fullName', 'username', 'status'],
  paranoid: false,
};

const primaryContactInclude = {
  model: ClientContact,
  as: 'primaryContact',
  attributes: ['id', 'fullName', 'jobTitle', 'email', 'phone'],
  where: { isPrimary: true },
  required: false,
};

const contactSummary = (contact) =>
  contact
    ? { id: contact.id, fullName: contact.fullName, jobTitle: contact.jobTitle, email: contact.email, phone: contact.phone }
    : null;

const invalid = (field, message) => AppError.validation([{ field, location: 'body', message }]);

function serialize(client) {
  return {
    id: client.id,
    type: client.type,
    name: client.name,
    tradeName: client.tradeName,
    taxIdType: client.taxIdType,
    taxId: client.taxId,
    taxIdDv: client.taxIdDv,
    countryCode: client.countryCode,
    city: client.city,
    address: client.address,
    email: client.email,
    phone: client.phone,
    website: client.website,
    status: client.status,
    source: client.source,
    owner: client.owner
      ? { id: client.owner.id, fullName: client.owner.fullName, username: client.owner.username, status: client.owner.status }
      : null,
    primaryContact: contactSummary(client.primaryContact),
    becameClientAt: client.becameClientAt,
    isArchived: Boolean(client.archivedAt),
    archivedAt: client.archivedAt,
    notes: client.notes,
    createdAt: client.createdAt,
    updatedAt: client.updatedAt,
  };
}

const snapshot = (client) => Object.fromEntries(FIELDS.map((field) => [field, client[field] ?? null]));

async function companyTimezone(companyId, transaction) {
  const company = await Company.findByPk(companyId, { attributes: ['timezone'], transaction });
  return company.timezone;
}

async function assertOwner(companyId, ownerUserId, transaction) {
  if (!ownerUserId) return;
  const owner = await User.findOne({ where: tenantWhere(companyId, { id: ownerUserId }), transaction });
  if (!owner) throw invalid('ownerUserId', 'El responsable no existe en la empresa');
  if (owner.status !== 'active') throw invalid('ownerUserId', 'El responsable debe ser un usuario activo');
}

function conflictFromUnique() {
  return AppError.conflict('Ya existe un cliente con esa identificación', [
    { field: 'taxId', message: 'Identificación ya registrada' },
  ]);
}

/* ------------------------------------------------------------------ */

async function list(companyId, filters) {
  const { page, limit, offset } = getPagination(filters);
  const where = tenantWhere(companyId);

  const archived = filters.archived ?? 'false';
  if (archived === 'false') where.archivedAt = null;
  if (archived === 'true') where.archivedAt = { [Op.ne]: null };

  if (filters.status) where.status = filters.status;
  if (filters.type) where.type = filters.type;
  if (filters.source) where.source = filters.source;
  if (filters.ownerId) where.ownerUserId = filters.ownerId;
  if (filters.search) {
    const term = `%${filters.search}%`;
    where[Op.or] = [
      { name: { [Op.like]: term } },
      { tradeName: { [Op.like]: term } },
      { taxId: { [Op.like]: term } },
      { email: { [Op.like]: term } },
      { city: { [Op.like]: term } },
    ];
  }

  const sortField = SORT_FIELDS[filters.sort] ?? 'name';
  const order = filters.order === 'desc' ? 'DESC' : 'ASC';

  const { rows, count } = await Client.findAndCountAll({
    where,
    include: [ownerInclude, primaryContactInclude],
    distinct: true,
    order: [[sortField, order], ['name', 'ASC']],
    limit,
    offset,
  });

  return { rows: rows.map(serialize), meta: buildPaginationMeta({ total: count, page, limit }) };
}

/** Detalle: incluye todos los contactos (principal primero). */
async function getById(companyId, id) {
  const client = await findInCompany(Client, companyId, id, {
    include: [ownerInclude, primaryContactInclude],
    notFoundMessage: 'Cliente no encontrado',
  });
  const contacts = await ClientContact.findAll({
    where: tenantWhere(companyId, { clientId: client.id }),
    order: [['isPrimary', 'DESC'], ['fullName', 'ASC']],
  });
  const openOpportunities = await Opportunity.count({ where: tenantWhere(companyId, { clientId: client.id, stage: OPEN_STAGES }) });
  return { ...serialize(client), contacts: contacts.map(contactService.serialize), openOpportunities };
}

async function create(companyId, data, actor) {
  try {
    return await sequelize.transaction(async (transaction) => {
      const values = Object.fromEntries(FIELDS.map((field) => [field, data[field] ?? null]));
      values.status = data.status ?? 'prospect';
      values.countryCode = data.countryCode ?? 'CO';
      values.becameClientAt = null;
      if (values.status !== 'prospect') values.becameClientAt = todayIn(await companyTimezone(companyId, transaction));

      assertTaxId(values);
      await assertOwner(companyId, values.ownerUserId, transaction);

      const client = await Client.create({ companyId, ...values }, { transaction });
      await audit.record(
        {
          ...actor,
          action: 'client.created',
          entityType: 'client',
          entityId: client.id,
          newValues: snapshot(client),
        },
        transaction
      );

      await client.reload({ include: [ownerInclude, primaryContactInclude], transaction });
      return serialize(client);
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw conflictFromUnique();
    throw error;
  }
}

async function update(companyId, id, data, actor) {
  try {
    return await sequelize.transaction(async (transaction) => {
      const client = await findInCompany(Client, companyId, id, {
        lock: transaction.LOCK.UPDATE,
        transaction,
        notFoundMessage: 'Cliente no encontrado',
      });
      if (client.archivedAt) {
        throw AppError.conflict('El cliente está archivado: desarchívalo antes de modificarlo');
      }

      const before = snapshot(client);
      const editable = FIELDS.filter((field) => field !== 'becameClientAt');
      const changes = Object.fromEntries(
        editable.filter((field) => data[field] !== undefined).map((field) => [field, data[field] ?? null])
      );

      // Si deja de ser NIT, el dígito de verificación no aplica.
      if (changes.taxIdType !== undefined && changes.taxIdType !== 'NIT' && changes.taxIdDv === undefined) {
        changes.taxIdDv = null;
      }

      // Ciclo de vida: un cliente no vuelve a ser prospecto.
      if (changes.status === 'prospect' && before.status !== 'prospect') {
        throw invalid('status', 'Un cliente no puede volver a ser prospecto; márcalo como inactivo');
      }
      if (changes.status && changes.status !== 'prospect' && before.status === 'prospect' && !before.becameClientAt) {
        changes.becameClientAt = todayIn(await companyTimezone(companyId, transaction));
      }

      const merged = { ...before, ...changes };
      assertTaxId(merged);
      if ('ownerUserId' in changes && changes.ownerUserId !== before.ownerUserId) {
        await assertOwner(companyId, changes.ownerUserId, transaction);
      }

      const diff = audit.diffValues(before, merged, Object.keys(changes));
      if (diff) {
        await client.update(changes, { transaction });
        await audit.record(
          { ...actor, action: 'client.updated', entityType: 'client', entityId: client.id, ...diff },
          transaction
        );
      }

      await client.reload({ include: [ownerInclude, primaryContactInclude], transaction });
      return serialize(client);
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw conflictFromUnique();
    throw error;
  }
}

/** Archivar (archived = true) o desarchivar (false). */
async function setArchived(companyId, id, archived, actor) {
  return sequelize.transaction(async (transaction) => {
    const client = await findInCompany(Client, companyId, id, {
      lock: transaction.LOCK.UPDATE,
      transaction,
      notFoundMessage: 'Cliente no encontrado',
    });

    if (Boolean(client.archivedAt) === archived) {
      throw AppError.conflict(archived ? 'El cliente ya está archivado' : 'El cliente no está archivado');
    }
    if (archived) {
      const open = await Opportunity.count({ where: tenantWhere(companyId, { clientId: client.id, stage: OPEN_STAGES }), transaction });
      if (open > 0) {
        throw AppError.conflict(
          `El cliente tiene ${open} ${open === 1 ? 'oportunidad abierta' : 'oportunidades abiertas'}: ciérralas (ganada o perdida) antes de archivarlo`
        );
      }
    }

    const archivedAt = archived ? new Date() : null;
    await client.update({ archivedAt }, { transaction });
    await audit.record(
      {
        ...actor,
        action: archived ? 'client.archived' : 'client.unarchived',
        entityType: 'client',
        entityId: client.id,
        oldValues: { archived: !archived },
        newValues: { archived },
      },
      transaction
    );

    await client.reload({ include: [ownerInclude, primaryContactInclude], transaction });
    return serialize(client);
  });
}

module.exports = { list, getById, create, update, setArchived };
