'use strict';

const { randomUUID } = require('node:crypto');

/**
 * Permiso projects.read_all (Fase 11, tarea 11.2): ver todos los proyectos.
 * Sin él, solo se ven los proyectos de los que se es responsable o miembro.
 *
 * Migración de DATOS para bases que ya existen (los seeders no se vuelven a
 * ejecutar): crea el permiso y lo asigna a los roles base que lo traen en
 * constants/permissions.js. En una base nueva los roles aún no existen; el
 * seeder de roles los crea después con el permiso incluido.
 */
const KEY = 'projects.read_all';
const ROLES_WITH_PERMISSION = ['superadmin', 'admin', 'finance', 'project_manager', 'sales'];

module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const [[existing]] = await queryInterface.sequelize.query('SELECT id FROM permissions WHERE `key` = ?', {
        replacements: [KEY],
        transaction,
      });
      let permissionId = existing?.id;
      if (!permissionId) {
        permissionId = randomUUID();
        const now = new Date();
        await queryInterface.bulkInsert(
          'permissions',
          [{ id: permissionId, key: KEY, module: 'projects', description: 'Ver todos los proyectos (no solo en los que participa)', created_at: now, updated_at: now }],
          { transaction }
        );
      }

      const [roles] = await queryInterface.sequelize.query(
        `SELECT r.id FROM roles r
         WHERE r.is_system = 1 AND r.slug IN (?)
           AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = r.id AND rp.permission_id = ?)`,
        { replacements: [ROLES_WITH_PERMISSION, permissionId], transaction }
      );
      if (roles.length > 0) {
        const now = new Date();
        await queryInterface.bulkInsert(
          'role_permissions',
          roles.map((role) => ({ role_id: role.id, permission_id: permissionId, created_at: now })),
          { transaction }
        );
      }
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const [[permission]] = await queryInterface.sequelize.query('SELECT id FROM permissions WHERE `key` = ?', {
        replacements: [KEY],
        transaction,
      });
      if (!permission) return;
      await queryInterface.sequelize.query('DELETE FROM role_permissions WHERE permission_id = ?', {
        replacements: [permission.id],
        transaction,
      });
      await queryInterface.sequelize.query('DELETE FROM permissions WHERE id = ?', { replacements: [permission.id], transaction });
    });
  },
};
