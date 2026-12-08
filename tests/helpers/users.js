'use strict';

/**
 * Usuarios de prueba aislados: cada prueba crea los suyos y los elimina al
 * terminar, así no depende del superadministrador del .env.
 */
const { randomUUID } = require('node:crypto');
const bcrypt = require('bcrypt');
const { Company, Role, User, UserRole, RefreshToken } = require('../../src/api/models');

const TEST_PASSWORD = 'Prueba12345';
let cachedHash;

async function createTestUser({
  role = 'developer',
  password = TEST_PASSWORD,
  status = 'active',
  mustChangePassword = false,
  email,
} = {}) {
  const company = await Company.findOne({ where: { slug: 'nexoon' } });
  const roleRecord = await Role.findOne({ where: { companyId: company.id, slug: role } });
  const suffix = randomUUID().slice(0, 8);

  if (password === TEST_PASSWORD && !cachedHash) cachedHash = await bcrypt.hash(TEST_PASSWORD, 4);
  const passwordHash =
    password === TEST_PASSWORD ? cachedHash : await bcrypt.hash(password, 4);

  const user = await User.create({
    companyId: company.id,
    fullName: `Usuario de prueba ${suffix}`,
    username: `test.${suffix}`,
    email: email ?? `test.${suffix}@nexcore.test`,
    passwordHash,
    status,
    mustChangePassword,
  });
  await UserRole.create({ userId: user.id, roleId: roleRecord.id });

  return { user, password };
}

async function removeTestUsers(users) {
  for (const { user } of users) {
    await RefreshToken.destroy({ where: { userId: user.id } });
    await UserRole.destroy({ where: { userId: user.id } });
    await User.destroy({ where: { id: user.id }, force: true });
  }
}

/** Extrae el valor de la cookie del refresh token de una respuesta. */
function getRefreshCookie(res) {
  const cookies = res.headers['set-cookie'] || [];
  const raw = cookies.find((c) => c.startsWith('nexcore_rt='));
  if (!raw) return { raw: undefined, value: undefined };
  return { raw, value: decodeURIComponent(raw.split(';')[0].split('=')[1]) };
}

module.exports = { createTestUser, removeTestUsers, getRefreshCookie, TEST_PASSWORD };
