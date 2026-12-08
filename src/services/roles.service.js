'use strict';

/**
 * Roles y catálogo de permisos.
 *
 * Roles personalizados (Fase 7.2):
 * - Los 6 roles base (isSystem) no se modifican ni se eliminan.
 * - Nombre único por empresa (sin distinguir mayúsculas ni tildes). El slug
 *   se genera del nombre al crearlo y no cambia.
 * - Solo permisos que existen en el catálogo.
 * - Nadie (salvo el superadministrador) puede dar a un rol permisos que él
 *   mismo no tiene: evita escalar privilegios a través de un rol.
 * - Un rol con usuarios asignados no se puede eliminar.
 * - Los cambios de permisos aplican de inmediato (se leen en cada petición).
 * - Crear, editar y eliminar queda en auditoría.
 */
const { Op } = require('sequelize');
const AppError = require('../utils/AppError');
const { Role, Permission, RolePermission, UserRole, sequelize } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const audit = require('./audit.service');

const permissionsInclude = {
  association: 'permissions',
  attributes: ['key'],
  through: { attributes: [] },
};

function serializeRole(role, usersCount) {
  return {
    id: role.id,
    slug: role.slug,
    name: role.name,
    description: role.description,
    isSystem: role.isSystem,
    usersCount,
    permissions: (role.permissions ?? []).map((p) => p.key).sort(),
  };
}

async function countUsersByRole(roleIds, transaction) {
  if (roleIds.length === 0) return new Map();
  const rows = await UserRole.findAll({
    attributes: ['roleId', [sequelize.fn('COUNT', sequelize.col('user_id')), 'total']],
    where: { roleId: roleIds },
    group: ['roleId'],
    raw: true,
    transaction,
  });
  return new Map(rows.map((row) => [row.roleId, Number(row.total)]));
}

async function listRoles(companyId) {
  const roles = await Role.findAll({
    where: tenantWhere(companyId),
    include: [permissionsInclude],
    order: [['isSystem', 'DESC'], ['name', 'ASC']],
  });
  const counts = await countUsersByRole(roles.map((r) => r.id));
  return roles.map((role) => serializeRole(role, counts.get(role.id) ?? 0));
}

async function getRole(companyId, id) {
  const role = await findInCompany(Role, companyId, id, {
    include: [permissionsInclude],
    notFoundMessage: 'Rol no encontrado',
  });
  const counts = await countUsersByRole([role.id]);
  return serializeRole(role, counts.get(role.id) ?? 0);
}

/** Catálogo agrupado por módulo, para la pantalla de roles del frontend. */
async function listPermissions() {
  const permissions = await Permission.findAll({
    attributes: ['key', 'module', 'description'],
    order: [['module', 'ASC'], ['key', 'ASC']],
  });
  const modules = new Map();
  for (const permission of permissions) {
    if (!modules.has(permission.module)) modules.set(permission.module, []);
    modules.get(permission.module).push({ key: permission.key, description: permission.description });
  }
  return [...modules].map(([module, items]) => ({ module, permissions: items }));
}

/* ------------------------------------------------------------------ */
/* Roles personalizados                                                */
/* ------------------------------------------------------------------ */

/** "Contador Externo" → "contador_externo" */
function slugify(name) {
  const base = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return base || 'rol';
}

async function uniqueSlug(companyId, name, transaction) {
  const base = slugify(name);
  let slug = base;
  for (let n = 2; await Role.count({ where: tenantWhere(companyId, { slug }), transaction }); n += 1) {
    slug = `${base}_${n}`;
  }
  return slug;
}

async function assertNameAvailable(companyId, name, exceptId, transaction) {
  const where = tenantWhere(companyId, { name });
  if (exceptId) where.id = { [Op.ne]: exceptId };
  // La intercalación de MySQL compara sin mayúsculas ni tildes.
  if (await Role.count({ where, transaction })) {
    throw AppError.conflict(`Ya existe un rol llamado "${name}"`, [{ field: 'name', message: 'Nombre en uso' }]);
  }
}

/** Claves pedidas → permisos del catálogo, verificando escalamiento de privilegios. */
async function resolvePermissions(keys, actor, transaction) {
  const unique = [...new Set(keys)];
  const permissions = await Permission.findAll({ where: { key: unique }, transaction });

  if (permissions.length !== unique.length) {
    const found = new Set(permissions.map((p) => p.key));
    const missing = unique.filter((key) => !found.has(key));
    throw AppError.validation([
      { field: 'permissions', location: 'body', message: `Permisos inexistentes: ${missing.join(', ')}` },
    ]);
  }

  if (!actor.isSuperadmin) {
    const own = new Set(actor.permissions ?? []);
    const notOwned = unique.filter((key) => !own.has(key));
    if (notOwned.length > 0) {
      throw AppError.forbidden(`No puedes otorgar permisos que tú no tienes: ${notOwned.join(', ')}`);
    }
  }
  return permissions;
}

async function createRole(companyId, data, actor) {
  return sequelize.transaction(async (transaction) => {
    await assertNameAvailable(companyId, data.name, null, transaction);
    const permissions = await resolvePermissions(data.permissions, actor, transaction);

    const role = await Role.create(
      {
        companyId,
        slug: await uniqueSlug(companyId, data.name, transaction),
        name: data.name,
        description: data.description ?? null,
        isSystem: false,
      },
      { transaction }
    );
    await RolePermission.bulkCreate(
      permissions.map((p) => ({ roleId: role.id, permissionId: p.id })),
      { transaction }
    );

    await audit.record(
      {
        ...actor,
        action: 'role.created',
        entityType: 'role',
        entityId: role.id,
        newValues: {
          name: role.name,
          slug: role.slug,
          description: role.description,
          permissions: permissions.map((p) => p.key).sort(),
        },
      },
      transaction
    );

    await role.reload({ include: [permissionsInclude], transaction });
    return serializeRole(role, 0);
  });
}

async function loadCustomRole(companyId, id, transaction) {
  const role = await findInCompany(Role, companyId, id, {
    include: [permissionsInclude],
    lock: transaction.LOCK.UPDATE,
    transaction,
    notFoundMessage: 'Rol no encontrado',
  });
  if (role.isSystem) {
    throw AppError.conflict(`"${role.name}" es un rol base del sistema y no se puede modificar`);
  }
  return role;
}

async function updateRole(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const role = await loadCustomRole(companyId, id, transaction);

    if (data.name !== undefined) await assertNameAvailable(companyId, data.name, role.id, transaction);

    const before = {
      name: role.name,
      description: role.description,
      permissions: role.permissions.map((p) => p.key).sort(),
    };

    let permissions = null;
    if (data.permissions !== undefined) {
      permissions = await resolvePermissions(data.permissions, actor, transaction);
      // Tampoco se pueden QUITAR permisos que uno no tiene (sería alterar un rol ajeno a su nivel).
      if (!actor.isSuperadmin) {
        const own = new Set(actor.permissions ?? []);
        const removed = before.permissions.filter((key) => !data.permissions.includes(key));
        const notOwned = removed.filter((key) => !own.has(key));
        if (notOwned.length > 0) {
          throw AppError.forbidden(`No puedes quitar permisos que tú no tienes: ${notOwned.join(', ')}`);
        }
      }
    }

    const changes = {};
    if (data.name !== undefined) changes.name = data.name;
    if (data.description !== undefined) changes.description = data.description ?? null;

    const after = {
      ...before,
      ...changes,
      ...(permissions ? { permissions: permissions.map((p) => p.key).sort() } : {}),
    };
    const fields = [...Object.keys(changes), ...(permissions ? ['permissions'] : [])];
    const diff = audit.diffValues(before, after, fields);

    if (diff) {
      if (Object.keys(changes).length > 0) await role.update(changes, { transaction });
      if (permissions && diff.newValues.permissions) {
        await RolePermission.destroy({ where: { roleId: role.id }, transaction });
        await RolePermission.bulkCreate(
          permissions.map((p) => ({ roleId: role.id, permissionId: p.id })),
          { transaction }
        );
      }
      await audit.record(
        { ...actor, action: 'role.updated', entityType: 'role', entityId: role.id, ...diff },
        transaction
      );
      await role.reload({ include: [permissionsInclude], transaction });
    }

    const counts = await countUsersByRole([role.id], transaction);
    return serializeRole(role, counts.get(role.id) ?? 0);
  });
}

async function deleteRole(companyId, id, actor) {
  return sequelize.transaction(async (transaction) => {
    const role = await loadCustomRole(companyId, id, transaction);

    const users = (await countUsersByRole([role.id], transaction)).get(role.id) ?? 0;
    if (users > 0) {
      throw AppError.conflict(
        `No puedes eliminar "${role.name}" porque ${users} usuario(s) lo tienen asignado. Primero cámbiales el rol.`
      );
    }

    await audit.record(
      {
        ...actor,
        action: 'role.deleted',
        entityType: 'role',
        entityId: role.id,
        oldValues: {
          name: role.name,
          slug: role.slug,
          description: role.description,
          permissions: role.permissions.map((p) => p.key).sort(),
        },
      },
      transaction
    );
    // role_permissions se elimina en cascada.
    await role.destroy({ transaction });
  });
}

module.exports = { listRoles, getRole, listPermissions, createRole, updateRole, deleteRole, slugify };
