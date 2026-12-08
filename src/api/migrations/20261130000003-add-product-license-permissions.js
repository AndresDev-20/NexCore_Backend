'use strict';

const { randomUUID } = require('node:crypto');

/**
 * Permisos de Productos y licencias (Fase 23, tarea 23.1).
 *
 * Migración de DATOS para bases que ya existen (los seeders no se vuelven a
 * ejecutar): crea los permisos y los asigna a los roles base según
 * constants/permissions.js. En una base nueva los roles aún no existen; el
 * seeder de roles los crea después con los permisos incluidos.
 */
const PERMISSIONS = [
  { key: 'products.read', description: 'Ver productos, planes, precios e instalaciones' },
  { key: 'products.manage', description: 'Crear y modificar productos, precios, manifiestos e instalaciones' },
  { key: 'licenses.read', description: 'Ver licencias y su historial' },
  { key: 'licenses.manage', description: 'Activar, cambiar, suspender, reactivar y cancelar licencias' },
];
const ROLES = {
  'products.read': ['superadmin', 'admin', 'finance', 'project_manager', 'sales'],
  'products.manage': ['superadmin', 'admin'],
  'licenses.read': ['superadmin', 'admin', 'finance', 'sales'],
  'licenses.manage': ['superadmin', 'admin', 'sales'],
};

module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      for (const permission of PERMISSIONS) {
        const [[existing]] = await queryInterface.sequelize.query('SELECT id FROM permissions WHERE `key` = ?', {
          replacements: [permission.key],
          transaction,
        });
        let permissionId = existing?.id;
        if (!permissionId) {
          permissionId = randomUUID();
          const now = new Date();
          await queryInterface.bulkInsert(
            'permissions',
            [{ id: permissionId, key: permission.key, module: permission.key.split('.')[0], description: permission.description, created_at: now, updated_at: now }],
            { transaction }
          );
        }
        const [roles] = await queryInterface.sequelize.query(
          `SELECT r.id FROM roles r
           WHERE r.is_system = 1 AND r.slug IN (?)
             AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = r.id AND rp.permission_id = ?)`,
          { replacements: [ROLES[permission.key], permissionId], transaction }
        );
        if (roles.length > 0) {
          const now = new Date();
          await queryInterface.bulkInsert(
            'role_permissions',
            roles.map((role) => ({ role_id: role.id, permission_id: permissionId, created_at: now })),
            { transaction }
          );
        }
      }
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const keys = PERMISSIONS.map((p) => p.key);
      const [rows] = await queryInterface.sequelize.query('SELECT id FROM permissions WHERE `key` IN (?)', { replacements: [keys], transaction });
      if (rows.length === 0) return;
      const ids = rows.map((r) => r.id);
      await queryInterface.sequelize.query('DELETE FROM role_permissions WHERE permission_id IN (?)', { replacements: [ids], transaction });
      await queryInterface.sequelize.query('DELETE FROM permissions WHERE id IN (?)', { replacements: [ids], transaction });
    });
  },
};
