'use strict';

/**
 * Equipo: colaboradores de Nexoon.
 *
 * Reglas:
 * - El costo por hora está en la moneda base de la empresa. Solo quien tiene
 *   `team.costs` puede verlo o modificarlo (sin ese permiso ni siquiera llega
 *   en la respuesta).
 * - La fecha de retiro no puede ser anterior a la de ingreso.
 * - Al desactivar sin fecha de retiro se usa la fecha de hoy (zona horaria de
 *   la empresa); al reactivar se borra la fecha de retiro.
 * - Tipo y número de documento van juntos; el mismo documento no se repite.
 * - El usuario vinculado debe ser de la empresa y solo puede estar vinculado a
 *   un colaborador.
 * - No se eliminan: se desactivan. Todo cambio queda en auditoría.
 */
const { Op, UniqueConstraintError } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, Employee, User, Company } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { todayIn } = require('../utils/dates');
const { sameDecimal } = require('../utils/decimal');
const audit = require('./audit.service');

const FIELDS = [
  'fullName', 'documentType', 'documentNumber', 'position', 'employmentType', 'status',
  'hireDate', 'endDate', 'email', 'phone', 'hourlyCost', 'notes', 'userId',
];

const SORT_FIELDS = { fullName: 'fullName', hireDate: 'hireDate', position: 'position' };

const userInclude = {
  model: User,
  as: 'user',
  attributes: ['id', 'fullName', 'username', 'status'],
  paranoid: false,
};

const invalid = (field, message) => AppError.validation([{ field, location: 'body', message }]);

function serialize(employee, { canSeeCosts, baseCurrency }) {
  const data = {
    id: employee.id,
    fullName: employee.fullName,
    documentType: employee.documentType,
    documentNumber: employee.documentNumber,
    position: employee.position,
    employmentType: employee.employmentType,
    status: employee.status,
    hireDate: employee.hireDate,
    endDate: employee.endDate,
    email: employee.email,
    phone: employee.phone,
    notes: employee.notes,
    user: employee.user
      ? {
          id: employee.user.id,
          fullName: employee.user.fullName,
          username: employee.user.username,
          status: employee.user.status,
        }
      : null,
    createdAt: employee.createdAt,
    updatedAt: employee.updatedAt,
  };
  if (canSeeCosts) {
    data.hourlyCost = employee.hourlyCost;
    data.costCurrency = baseCurrency;
  }
  return data;
}

async function baseCurrencyOf(companyId, transaction) {
  const company = await Company.findByPk(companyId, { attributes: ['baseCurrency', 'timezone'], transaction });
  return { baseCurrency: company.baseCurrency, timezone: company.timezone };
}

function conflictFromUnique(error) {
  // MySQL informa el nombre de la restricción violada (no siempre los campos).
  const detail = [error.parent?.sqlMessage, error.original?.sqlMessage, error.message].filter(Boolean).join(' ');
  if (detail.includes('employees_company_user_unique')) {
    return AppError.conflict('Ese usuario ya está vinculado a otro colaborador', [
      { field: 'userId', message: 'Usuario ya vinculado' },
    ]);
  }
  return AppError.conflict('Ya existe un colaborador con ese documento', [
    { field: 'documentNumber', message: 'Documento ya registrado' },
  ]);
}

/** Valida la combinación final de datos (lo existente + los cambios). */
function assertConsistency(merged) {
  const hasType = Boolean(merged.documentType);
  const hasNumber = Boolean(merged.documentNumber);
  if (hasType !== hasNumber) {
    throw invalid(hasType ? 'documentNumber' : 'documentType', 'Tipo y número de documento van juntos');
  }
  if (merged.endDate && merged.endDate < merged.hireDate) {
    throw invalid('endDate', 'La fecha de retiro no puede ser anterior a la de ingreso');
  }
}

async function assertUserLinkable(companyId, userId, transaction) {
  if (!userId) return;
  const user = await User.findOne({ where: tenantWhere(companyId, { id: userId }), transaction });
  if (!user) throw invalid('userId', 'El usuario no existe en la empresa');
}

/* ------------------------------------------------------------------ */

async function list(companyId, filters, { canSeeCosts }) {
  const { page, limit, offset } = getPagination(filters);
  const where = tenantWhere(companyId);
  if (filters.status) where.status = filters.status;
  if (filters.employmentType) where.employmentType = filters.employmentType;
  if (filters.search) {
    const term = `%${filters.search}%`;
    where[Op.or] = [
      { fullName: { [Op.like]: term } },
      { documentNumber: { [Op.like]: term } },
      { email: { [Op.like]: term } },
      { position: { [Op.like]: term } },
    ];
  }

  const sortField = SORT_FIELDS[filters.sort] ?? 'fullName';
  const order = filters.order === 'desc' ? 'DESC' : 'ASC';
  const { baseCurrency } = await baseCurrencyOf(companyId);

  const { rows, count } = await Employee.findAndCountAll({
    where,
    include: [userInclude],
    order: [[sortField, order], ['fullName', 'ASC']],
    limit,
    offset,
  });

  return {
    rows: rows.map((employee) => serialize(employee, { canSeeCosts, baseCurrency })),
    meta: buildPaginationMeta({ total: count, page, limit }),
  };
}

async function getById(companyId, id, { canSeeCosts }) {
  const employee = await findInCompany(Employee, companyId, id, {
    include: [userInclude],
    notFoundMessage: 'Colaborador no encontrado',
  });
  const { baseCurrency } = await baseCurrencyOf(companyId);
  return serialize(employee, { canSeeCosts, baseCurrency });
}

async function create(companyId, data, actor) {
  if (data.hourlyCost != null && !actor.canSeeCosts) {
    throw AppError.forbidden('Registrar el costo por hora requiere el permiso de ver costos del equipo');
  }

  try {
    return await sequelize.transaction(async (transaction) => {
      const { baseCurrency, timezone } = await baseCurrencyOf(companyId, transaction);
      const values = {
        fullName: data.fullName,
        documentType: data.documentType ?? null,
        documentNumber: data.documentNumber ?? null,
        position: data.position,
        employmentType: data.employmentType,
        status: data.status ?? 'active',
        hireDate: data.hireDate,
        endDate: data.endDate ?? null,
        email: data.email ?? null,
        phone: data.phone ?? null,
        hourlyCost: data.hourlyCost ?? null,
        notes: data.notes ?? null,
        userId: data.userId ?? null,
      };
      if (values.status === 'inactive' && !values.endDate) values.endDate = todayIn(timezone);

      assertConsistency(values);
      await assertUserLinkable(companyId, values.userId, transaction);

      const employee = await Employee.create({ companyId, ...values }, { transaction });
      await audit.record(
        {
          ...actor,
          action: 'employee.created',
          entityType: 'employee',
          entityId: employee.id,
          newValues: Object.fromEntries(FIELDS.map((field) => [field, employee[field] ?? null])),
        },
        transaction
      );

      await employee.reload({ include: [userInclude], transaction });
      return serialize(employee, { canSeeCosts: actor.canSeeCosts, baseCurrency });
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw conflictFromUnique(error);
    throw error;
  }
}

async function update(companyId, id, data, actor) {
  if (data.hourlyCost !== undefined && !actor.canSeeCosts) {
    throw AppError.forbidden('Modificar el costo por hora requiere el permiso de ver costos del equipo');
  }

  try {
    return await sequelize.transaction(async (transaction) => {
      const { baseCurrency, timezone } = await baseCurrencyOf(companyId, transaction);
      const employee = await findInCompany(Employee, companyId, id, {
        lock: transaction.LOCK.UPDATE,
        transaction,
        notFoundMessage: 'Colaborador no encontrado',
      });

      const before = Object.fromEntries(FIELDS.map((field) => [field, employee[field] ?? null]));
      const changes = Object.fromEntries(
        FIELDS.filter((field) => data[field] !== undefined).map((field) => [field, data[field] ?? null])
      );

      // Costo: comparación decimal exacta ('50000' y '50000.00' son lo mismo).
      if ('hourlyCost' in changes && changes.hourlyCost !== null && before.hourlyCost !== null
        && sameDecimal(changes.hourlyCost, before.hourlyCost, 2)) {
        delete changes.hourlyCost;
      }

      // Estado ↔ fecha de retiro
      if (changes.status === 'inactive' && before.status === 'active' && !changes.endDate && !before.endDate) {
        changes.endDate = todayIn(timezone);
      }
      if (changes.status === 'active' && before.status === 'inactive' && changes.endDate === undefined) {
        changes.endDate = null;
      }

      const merged = { ...before, ...changes };
      assertConsistency(merged);
      if ('userId' in changes && changes.userId !== before.userId) {
        await assertUserLinkable(companyId, changes.userId, transaction);
      }

      const diff = audit.diffValues(before, merged, Object.keys(changes));
      if (diff) {
        await employee.update(changes, { transaction });
        await audit.record(
          { ...actor, action: 'employee.updated', entityType: 'employee', entityId: employee.id, ...diff },
          transaction
        );
      }

      await employee.reload({ include: [userInclude], transaction });
      return serialize(employee, { canSeeCosts: actor.canSeeCosts, baseCurrency });
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw conflictFromUnique(error);
    throw error;
  }
}

module.exports = { list, getById, create, update };
