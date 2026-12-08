'use strict';

/**
 * Gestión de usuarios de la empresa.
 *
 * Reglas de protección:
 * - Nadie se desactiva a sí mismo ni se quita su propio rol de superadministrador.
 * - Siempre queda al menos un superadministrador activo en la empresa.
 * - Solo un superadministrador crea, modifica o restablece a otro
 *   superadministrador, o asigna/quita ese rol.
 * - Cada usuario tiene al menos un rol, y solo roles de su empresa.
 * - Quien no es superadministrador no puede asignar un rol con permisos que
 *   él mismo no tiene (evita escalar privilegios con roles personalizados).
 * - Desactivar o restablecer la contraseña cierra todas sus sesiones.
 * - Las contraseñas temporales se devuelven una sola vez y obligan a cambiarlas.
 * - Todo queda en auditoría (nunca la contraseña).
 */
const { Op, UniqueConstraintError } = require('sequelize');
const bcrypt = require('bcrypt');
const config = require('../config/env');
const AppError = require('../utils/AppError');
const { sequelize, User, Role, UserRole, RefreshToken } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { generateTemporaryPassword } = require('../utils/password');
const { SUPERADMIN_ROLE } = require('./access.service');
const audit = require('./audit.service');

const SORT_FIELDS = {
  fullName: 'fullName',
  username: 'username',
  createdAt: 'createdAt',
  lastLoginAt: 'lastLoginAt',
};

const roleInclude = {
  model: Role,
  as: 'roles',
  attributes: ['id', 'slug', 'name'],
  through: { attributes: [] },
};

function serialize(user) {
  return {
    id: user.id,
    fullName: user.fullName,
    username: user.username,
    email: user.email,
    status: user.status,
    mustChangePassword: user.mustChangePassword,
    isLocked: Boolean(user.lockedUntil && user.lockedUntil > new Date()),
    lastLoginAt: user.lastLoginAt,
    createdAt: user.createdAt,
    roles: (user.roles ?? [])
      .map((role) => ({ id: role.id, slug: role.slug, name: role.name }))
      .sort((a, b) => a.name.localeCompare(b.name, 'es')),
  };
}

const roleSlugs = (roles) => roles.map((role) => role.slug).sort();
const isSuperadminUser = (roles) => roles.some((role) => role.slug === SUPERADMIN_ROLE);

function conflictFromUnique(error) {
  const field = error.errors?.[0]?.path;
  if (field === 'email') return AppError.conflict('Ya existe un usuario con ese correo', [{ field: 'email', message: 'Correo en uso' }]);
  return AppError.conflict('Ya existe un usuario con ese nombre de usuario', [{ field: 'username', message: 'Usuario en uso' }]);
}

/** Roles pedidos → registros de la empresa. 422 si alguno no existe o es de otra empresa. */
async function resolveRoles(companyId, roleIds, transaction) {
  const unique = [...new Set(roleIds)];
  const roles = await Role.findAll({
    where: tenantWhere(companyId, { id: unique }),
    include: [{ association: 'permissions', attributes: ['key'], through: { attributes: [] } }],
    transaction,
  });
  if (roles.length !== unique.length) {
    throw AppError.validation([{ field: 'roleIds', location: 'body', message: 'Uno o más roles no existen' }]);
  }
  return roles;
}

/**
 * Un actor que no es superadministrador solo puede asignar roles cuyos
 * permisos él ya tiene. `alreadyAssigned` = roles que el usuario ya tenía
 * (mantenerlos no es escalar).
 */
function assertCanAssign(roles, actor, alreadyAssigned = []) {
  if (actor.isSuperadmin) return;
  const own = new Set(actor.permissions ?? []);
  const keep = new Set(alreadyAssigned.map((role) => role.id));
  for (const role of roles) {
    if (keep.has(role.id)) continue;
    const notOwned = (role.permissions ?? []).map((p) => p.key).filter((key) => !own.has(key));
    if (notOwned.length > 0) {
      throw AppError.forbidden(
        `No puedes asignar el rol "${role.name}": incluye permisos que tú no tienes (${notOwned.join(', ')})`
      );
    }
  }
}

/** Superadministradores activos de la empresa, excluyendo a `exceptUserId`. */
async function countOtherActiveSuperadmins(companyId, exceptUserId, transaction) {
  return User.count({
    where: tenantWhere(companyId, { status: 'active', id: { [Op.ne]: exceptUserId } }),
    include: [{ model: Role, as: 'roles', where: { slug: SUPERADMIN_ROLE }, through: { attributes: [] } }],
    distinct: true,
    transaction,
  });
}

async function revokeSessions(userId, reason, transaction) {
  await RefreshToken.update(
    { revokedAt: new Date(), revokedReason: reason },
    { where: { userId, revokedAt: null }, transaction }
  );
}

/* ------------------------------------------------------------------ */

async function list(companyId, filters = {}) {
  const { page, limit, offset } = getPagination(filters);
  const where = tenantWhere(companyId);

  if (filters.status) where.status = filters.status;
  if (filters.search) {
    const term = `%${filters.search}%`;
    where[Op.or] = [
      { fullName: { [Op.like]: term } },
      { username: { [Op.like]: term } },
      { email: { [Op.like]: term } },
    ];
  }
  if (filters.role) {
    const links = await UserRole.findAll({
      attributes: ['userId'],
      include: [{ model: Role, as: 'role', attributes: [], where: tenantWhere(companyId, { slug: filters.role }) }],
      raw: true,
    });
    where.id = links.map((link) => link.userId);
  }

  const sortField = SORT_FIELDS[filters.sort] ?? 'fullName';
  const order = filters.order === 'desc' ? 'DESC' : 'ASC';

  const { rows, count } = await User.findAndCountAll({
    where,
    include: [roleInclude],
    order: [[sortField, order], ['username', 'ASC']],
    limit,
    offset,
    distinct: true,
  });

  return { rows: rows.map(serialize), meta: buildPaginationMeta({ total: count, page, limit }) };
}

async function getById(companyId, id) {
  const user = await findInCompany(User, companyId, id, {
    include: [roleInclude],
    notFoundMessage: 'Usuario no encontrado',
  });
  return serialize(user);
}

async function create(companyId, data, actor) {
  try {
    return await sequelize.transaction(async (transaction) => {
      const roles = await resolveRoles(companyId, data.roleIds, transaction);
      if (isSuperadminUser(roles) && !actor.isSuperadmin) {
        throw AppError.forbidden('Solo un superadministrador puede crear otro superadministrador');
      }
      assertCanAssign(roles, actor);

      const temporaryPassword = generateTemporaryPassword();
      const user = await User.create(
        {
          companyId,
          fullName: data.fullName,
          username: data.username,
          email: data.email ?? null,
          passwordHash: await bcrypt.hash(temporaryPassword, config.auth.bcryptRounds),
          status: 'active',
          mustChangePassword: true,
        },
        { transaction }
      );
      await UserRole.bulkCreate(
        roles.map((role) => ({ userId: user.id, roleId: role.id })),
        { transaction }
      );

      await audit.record(
        {
          ...actor,
          action: 'user.created',
          entityType: 'user',
          entityId: user.id,
          newValues: {
            fullName: user.fullName,
            username: user.username,
            email: user.email,
            roles: roleSlugs(roles),
          },
        },
        transaction
      );

      await user.reload({ include: [roleInclude], transaction });
      return { user: serialize(user), temporaryPassword };
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw conflictFromUnique(error);
    throw error;
  }
}

async function update(companyId, id, data, actor) {
  try {
    return await sequelize.transaction(async (transaction) => {
      const user = await findInCompany(User, companyId, id, {
        include: [roleInclude],
        lock: transaction.LOCK.UPDATE,
        transaction,
        notFoundMessage: 'Usuario no encontrado',
      });

      const isSelf = user.id === actor.userId;
      const wasSuperadmin = isSuperadminUser(user.roles);

      if (wasSuperadmin && !actor.isSuperadmin) {
        throw AppError.forbidden('Solo un superadministrador puede modificar a otro superadministrador');
      }

      // Roles nuevos (si se enviaron)
      let newRoles = user.roles;
      if (data.roleIds !== undefined) {
        newRoles = await resolveRoles(companyId, data.roleIds, transaction);
        const willBeSuperadmin = isSuperadminUser(newRoles);
        if (willBeSuperadmin !== wasSuperadmin && !actor.isSuperadmin) {
          throw AppError.forbidden('Solo un superadministrador puede asignar o quitar ese rol');
        }
        if (isSelf && wasSuperadmin && !willBeSuperadmin) {
          throw AppError.conflict('No puedes quitarte tu propio rol de superadministrador');
        }
        assertCanAssign(newRoles, actor, user.roles);
      }

      const newStatus = data.status ?? user.status;
      if (isSelf && newStatus !== 'active') {
        throw AppError.conflict('No puedes desactivar tu propio usuario');
      }

      // Debe quedar al menos un superadministrador activo.
      const staysActiveSuperadmin = newStatus === 'active' && isSuperadminUser(newRoles);
      if (wasSuperadmin && user.status === 'active' && !staysActiveSuperadmin) {
        const others = await countOtherActiveSuperadmins(companyId, user.id, transaction);
        if (others === 0) {
          throw AppError.conflict('Debe quedar al menos un superadministrador activo en la empresa');
        }
      }

      // Cambios y auditoría
      const fields = ['fullName', 'email', 'status'].filter((field) => data[field] !== undefined);
      const before = {
        fullName: user.fullName,
        email: user.email,
        status: user.status,
        roles: roleSlugs(user.roles),
      };
      const changes = Object.fromEntries(fields.map((field) => [field, data[field] ?? null]));
      const after = { ...before, ...changes, roles: roleSlugs(newRoles) };
      const auditFields = [...fields, ...(data.roleIds !== undefined ? ['roles'] : [])];
      const diff = audit.diffValues(before, after, auditFields);

      if (!diff) return serialize(user);

      if (Object.keys(changes).length > 0) await user.update(changes, { transaction });

      if (data.roleIds !== undefined && diff.newValues.roles) {
        await UserRole.destroy({ where: { userId: user.id }, transaction });
        await UserRole.bulkCreate(
          newRoles.map((role) => ({ userId: user.id, roleId: role.id })),
          { transaction }
        );
      }

      if (changes.status === 'inactive' && before.status === 'active') {
        await revokeSessions(user.id, 'user_deactivated', transaction);
      }

      await audit.record(
        { ...actor, action: 'user.updated', entityType: 'user', entityId: user.id, ...diff },
        transaction
      );

      await user.reload({ include: [roleInclude], transaction });
      return serialize(user);
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw conflictFromUnique(error);
    throw error;
  }
}

async function resetPassword(companyId, id, actor) {
  return sequelize.transaction(async (transaction) => {
    const user = await findInCompany(User, companyId, id, {
      include: [roleInclude],
      lock: transaction.LOCK.UPDATE,
      transaction,
      notFoundMessage: 'Usuario no encontrado',
    });

    if (user.id === actor.userId) {
      throw AppError.conflict('Para tu propia contraseña usa "Cambiar contraseña" en tu menú de usuario');
    }
    if (isSuperadminUser(user.roles) && !actor.isSuperadmin) {
      throw AppError.forbidden('Solo un superadministrador puede restablecer a otro superadministrador');
    }

    const temporaryPassword = generateTemporaryPassword();
    await user.update(
      {
        passwordHash: await bcrypt.hash(temporaryPassword, config.auth.bcryptRounds),
        mustChangePassword: true,
        passwordChangedAt: new Date(),
        failedLoginAttempts: 0,
        lockedUntil: null,
      },
      { transaction }
    );
    await revokeSessions(user.id, 'password_reset', transaction);

    await audit.record(
      { ...actor, action: 'user.password_reset', entityType: 'user', entityId: user.id },
      transaction
    );

    return { user: serialize(user), temporaryPassword };
  });
}

module.exports = { list, getById, create, update, resetPassword };
