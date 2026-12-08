'use strict';

/**
 * Roles y permisos efectivos de un usuario, leídos de la base en cada consulta.
 * El superadministrador recibe siempre todos los permisos del catálogo.
 */
const { Role, Permission } = require('../api/models');

const SUPERADMIN_ROLE = 'superadmin';

async function getUserAccess(userId) {
  const roles = await Role.findAll({
    attributes: ['id', 'slug', 'name'],
    include: [
      { association: 'users', attributes: [], where: { id: userId }, through: { attributes: [] } },
      { association: 'permissions', attributes: ['key'], through: { attributes: [] } },
    ],
  });

  const isSuperadmin = roles.some((role) => role.slug === SUPERADMIN_ROLE);

  let permissions;
  if (isSuperadmin) {
    const all = await Permission.findAll({ attributes: ['key'] });
    permissions = all.map((p) => p.key);
  } else {
    permissions = [...new Set(roles.flatMap((role) => role.permissions.map((p) => p.key)))];
  }

  return {
    isSuperadmin,
    roles: roles.map((role) => ({ slug: role.slug, name: role.name })),
    permissions: permissions.sort(),
  };
}

module.exports = { getUserAccess, SUPERADMIN_ROLE };
