'use strict';

const { randomUUID } = require('node:crypto');
const { SYSTEM_ROLES, resolveRolePermissions } = require('../../constants/permissions');

/** Crea los 6 roles base de Nexoon y les asigna sus permisos. */
module.exports = {
  async up(queryInterface) {
    const transaction = await queryInterface.sequelize.transaction();
    try {
      const [[company]] = await queryInterface.sequelize.query(
        "SELECT id FROM companies WHERE slug = 'nexoon' LIMIT 1",
        { transaction }
      );
      if (!company) throw new Error('No existe la empresa Nexoon. Ejecuta primero su seeder.');

      const [permissionRows] = await queryInterface.sequelize.query(
        'SELECT id, `key` FROM permissions',
        { transaction }
      );
      const permissionIds = new Map(permissionRows.map((row) => [row.key, row.id]));
      const now = new Date();

      for (const role of SYSTEM_ROLES) {
        const [[existingRole]] = await queryInterface.sequelize.query(
          'SELECT id FROM roles WHERE company_id = ? AND slug = ? LIMIT 1',
          { replacements: [company.id, role.slug], transaction }
        );

        const roleId = existingRole?.id ?? randomUUID();
        if (!existingRole) {
          await queryInterface.bulkInsert(
            'roles',
            [
              {
                id: roleId,
                company_id: company.id,
                slug: role.slug,
                name: role.name,
                description: role.description,
                is_system: true,
                created_at: now,
                updated_at: now,
              },
            ],
            { transaction }
          );
        }

        const [assigned] = await queryInterface.sequelize.query(
          'SELECT permission_id FROM role_permissions WHERE role_id = ?',
          { replacements: [roleId], transaction }
        );
        const assignedIds = new Set(assigned.map((row) => row.permission_id));

        const links = resolveRolePermissions(role)
          .map((key) => {
            const permissionId = permissionIds.get(key);
            if (!permissionId) throw new Error(`Permiso inexistente en el rol ${role.slug}: ${key}`);
            return permissionId;
          })
          .filter((permissionId) => !assignedIds.has(permissionId))
          .map((permissionId) => ({ role_id: roleId, permission_id: permissionId, created_at: now }));

        if (links.length > 0) {
          await queryInterface.bulkInsert('role_permissions', links, { transaction });
        }
      }

      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },

  async down(queryInterface, Sequelize) {
    // user_roles tiene ON DELETE RESTRICT: si un usuario usa el rol, la reversión falla
    // a propósito para no dejar usuarios sin rol. Revierte primero el seeder del administrador.
    await queryInterface.bulkDelete('roles', {
      slug: { [Sequelize.Op.in]: SYSTEM_ROLES.map((role) => role.slug) },
      is_system: true,
    });
  },
};
