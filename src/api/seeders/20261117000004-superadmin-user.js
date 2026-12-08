'use strict';

const path = require('node:path');
const { randomUUID } = require('node:crypto');
const bcrypt = require('bcrypt');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../../../.env'), quiet: true });

const BCRYPT_ROUNDS = 12;

/**
 * Crea el superadministrador inicial con ADMIN_USERNAME, ADMIN_EMAIL y
 * ADMIN_PASSWORD del .env. La contraseña se guarda solo como hash bcrypt.
 * Debe cambiarse en el primer inicio de sesión (must_change_password).
 */
function readAdminFromEnv() {
  const username = (process.env.ADMIN_USERNAME || '').trim().toLowerCase();
  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase() || null;
  const password = process.env.ADMIN_PASSWORD || '';
  const fullName = (process.env.ADMIN_FULL_NAME || '').trim() || 'Administrador';

  if (!/^[a-z0-9._-]{3,50}$/.test(username)) {
    throw new Error('ADMIN_USERNAME es obligatorio (3-50 caracteres: letras, números, . _ -)');
  }
  if (password.length < 8 || !/[a-zA-Z]/.test(password) || !/\d/.test(password)) {
    throw new Error('ADMIN_PASSWORD debe tener al menos 8 caracteres, con letras y números');
  }
  return { username, email, password, fullName };
}

module.exports = {
  async up(queryInterface) {
    const admin = readAdminFromEnv();
    const transaction = await queryInterface.sequelize.transaction();
    try {
      const [[existing]] = await queryInterface.sequelize.query(
        'SELECT id FROM users WHERE username = ? LIMIT 1',
        { replacements: [admin.username], transaction }
      );
      if (existing) {
        await transaction.commit();
        return;
      }

      const [[company]] = await queryInterface.sequelize.query(
        "SELECT id FROM companies WHERE slug = 'nexoon' LIMIT 1",
        { transaction }
      );
      const [[role]] = await queryInterface.sequelize.query(
        "SELECT id FROM roles WHERE company_id = ? AND slug = 'superadmin' LIMIT 1",
        { replacements: [company?.id], transaction }
      );
      if (!company || !role) throw new Error('Faltan la empresa Nexoon o el rol superadmin.');

      const userId = randomUUID();
      const now = new Date();

      await queryInterface.bulkInsert(
        'users',
        [
          {
            id: userId,
            company_id: company.id,
            full_name: admin.fullName,
            username: admin.username,
            email: admin.email,
            password_hash: await bcrypt.hash(admin.password, BCRYPT_ROUNDS),
            status: 'active',
            must_change_password: true,
            failed_login_attempts: 0,
            password_changed_at: null,
            created_at: now,
            updated_at: now,
          },
        ],
        { transaction }
      );

      await queryInterface.bulkInsert(
        'user_roles',
        [{ user_id: userId, role_id: role.id, created_at: now }],
        { transaction }
      );

      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },

  async down(queryInterface) {
    const username = (process.env.ADMIN_USERNAME || '').trim().toLowerCase();
    if (!username) return;
    // user_roles se elimina en cascada.
    await queryInterface.bulkDelete('users', { username });
  },
};
