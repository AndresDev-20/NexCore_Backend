'use strict';

process.env.NODE_ENV = 'test';

const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');
const { UniqueConstraintError, ForeignKeyConstraintError } = require('sequelize');

const db = require('../src/api/models');
const { PERMISSIONS, SYSTEM_ROLES, ALL_KEYS } = require('../src/constants/permissions');

const { sequelize, Company, User, Role, Permission } = db;

after(() => sequelize.close());

/** Ejecuta `fn` dentro de una transacción que siempre se revierte (no ensucia la base). */
async function inRollback(fn) {
  const transaction = await sequelize.transaction();
  try {
    await fn(transaction);
  } finally {
    await transaction.rollback();
  }
}

async function getNexoon() {
  return Company.findOne({ where: { slug: 'nexoon' } });
}

async function rolePermissionKeys(slug) {
  const role = await Role.findOne({ where: { slug }, include: ['permissions'] });
  return role.permissions.map((p) => p.key).sort();
}

describe('Tarea 3.1 — catálogo de permisos (sin base de datos)', () => {
  it('las claves son únicas y siguen el formato modulo.accion', () => {
    assert.equal(new Set(ALL_KEYS).size, ALL_KEYS.length);
    for (const key of ALL_KEYS) assert.match(key, /^[a-z_]+\.[a-z_]+$/);
  });

  it('cada rol base solo usa permisos que existen en el catálogo', () => {
    for (const role of SYSTEM_ROLES) {
      if (role.permissions === '*') continue;
      for (const key of role.permissions) {
        assert.ok(ALL_KEYS.includes(key), `${role.slug} usa un permiso inexistente: ${key}`);
      }
    }
  });
});

describe('Tarea 3.1 — migraciones y seeders', () => {
  it('existen las tablas de autenticación', async () => {
    const tables = (await sequelize.getQueryInterface().showAllTables()).sort();
    for (const table of ['companies', 'users', 'roles', 'permissions', 'role_permissions', 'user_roles']) {
      assert.ok(tables.includes(table), `falta la tabla ${table}`);
    }
  });

  it('la empresa Nexoon existe con sus valores por defecto', async () => {
    const company = await getNexoon();
    assert.ok(company);
    assert.equal(company.name, 'Nexoon');
    assert.equal(company.baseCurrency, 'COP');
    assert.equal(company.countryCode, 'CO');
    assert.equal(company.timezone, 'America/Bogota');
    assert.match(company.id, /^[0-9a-f-]{36}$/);
  });

  it('el catálogo completo de permisos está cargado', async () => {
    assert.equal(await Permission.count(), PERMISSIONS.length);
  });

  it('existen los 6 roles base, marcados como de sistema', async () => {
    const roles = await Role.findAll({ where: { isSystem: true } });
    assert.deepEqual(
      roles.map((r) => r.slug).sort(),
      SYSTEM_ROLES.map((r) => r.slug).sort()
    );
  });

  it('superadmin tiene todos los permisos', async () => {
    assert.deepEqual(await rolePermissionKeys('superadmin'), [...ALL_KEYS].sort());
  });

  it('admin no puede modificar la empresa, los roles ni anular registros financieros', async () => {
    const keys = await rolePermissionKeys('admin');
    for (const key of ['company.update', 'roles.manage', 'finance.void']) {
      assert.ok(!keys.includes(key), `admin no debería tener ${key}`);
    }
    assert.ok(keys.includes('finance.approve'));
  });

  it('desarrollador y comercial no ven información financiera', async () => {
    for (const slug of ['developer', 'sales']) {
      const keys = await rolePermissionKeys(slug);
      const financial = keys.filter(
        (k) => k.startsWith('finance.') || k.endsWith('.financial') || k.endsWith('.costs')
      );
      assert.deepEqual(financial, [], `${slug} tiene permisos financieros: ${financial}`);
    }
  });

  it('el superadministrador inicial se creó desde el .env', async () => {
    const admin = await User.scope('withPassword').findOne({
      where: { username: process.env.ADMIN_USERNAME.toLowerCase() },
      include: ['roles', 'company'],
    });

    assert.ok(admin);
    assert.equal(admin.company.slug, 'nexoon');
    assert.deepEqual(admin.roles.map((r) => r.slug), ['superadmin']);
    assert.equal(admin.mustChangePassword, true);
    assert.match(admin.passwordHash, /^\$2[aby]\$12\$/);
    assert.equal(await bcrypt.compare(process.env.ADMIN_PASSWORD, admin.passwordHash), true);
  });
});

describe('Tarea 3.1 — reglas de los modelos', () => {
  it('el hash de la contraseña nunca se devuelve por defecto ni en JSON', async () => {
    const user = await User.findOne();
    assert.equal(user.passwordHash, undefined);

    const withPassword = await User.scope('withPassword').findOne();
    assert.ok(withPassword.passwordHash);
    assert.equal('passwordHash' in withPassword.toJSON(), false);
  });

  it('username y email se guardan en minúsculas y sin espacios', async () => {
    await inRollback(async (transaction) => {
      const company = await getNexoon();
      const user = await User.create(
        {
          companyId: company.id,
          fullName: 'Prueba Mayúsculas',
          username: '  Ana.Perez ',
          email: ' Ana.Perez@Nexoon.CO ',
          passwordHash: 'x'.repeat(60),
        },
        { transaction }
      );
      assert.equal(user.username, 'ana.perez');
      assert.equal(user.email, 'ana.perez@nexoon.co');
    });
  });

  it('no permite dos usuarios con el mismo username', async () => {
    await inRollback(async (transaction) => {
      const company = await getNexoon();
      await assert.rejects(
        User.create(
          {
            companyId: company.id,
            fullName: 'Duplicado',
            username: process.env.ADMIN_USERNAME,
            passwordHash: 'x'.repeat(60),
          },
          { transaction }
        ),
        UniqueConstraintError
      );
    });
  });

  it('no permite un usuario de una empresa inexistente', async () => {
    await inRollback(async (transaction) => {
      await assert.rejects(
        User.create(
          {
            companyId: '00000000-0000-4000-8000-000000000000',
            fullName: 'Sin empresa',
            username: 'sin.empresa',
            passwordHash: 'x'.repeat(60),
          },
          { transaction }
        ),
        ForeignKeyConstraintError
      );
    });
  });

  it('no permite repetir el slug de un rol dentro de la misma empresa', async () => {
    await inRollback(async (transaction) => {
      const company = await getNexoon();
      await assert.rejects(
        Role.create({ companyId: company.id, slug: 'admin', name: 'Otro admin' }, { transaction }),
        UniqueConstraintError
      );
    });
  });

  it('no permite borrar un rol que tiene usuarios asignados', async () => {
    await inRollback(async (transaction) => {
      const role = await Role.findOne({ where: { slug: 'superadmin' }, transaction });
      await assert.rejects(role.destroy({ transaction }), ForeignKeyConstraintError);
    });
  });

  it('borrar un usuario es lógico: el registro se conserva', async () => {
    await inRollback(async (transaction) => {
      const company = await getNexoon();
      const user = await User.create(
        {
          companyId: company.id,
          fullName: 'Usuario temporal',
          username: 'usuario.temporal',
          passwordHash: 'x'.repeat(60),
        },
        { transaction }
      );
      await user.destroy({ transaction });

      assert.equal(await User.findByPk(user.id, { transaction }), null);
      const archived = await User.findByPk(user.id, { paranoid: false, transaction });
      assert.ok(archived.deletedAt instanceof Date);
    });
  });
});
