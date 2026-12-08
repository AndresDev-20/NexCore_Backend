'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const {
  sequelize, Company, Role, Permission, RolePermission, UserRole, User, Employee, AuditLog,
} = require('../src/api/models');
const { todayIn } = require('../src/utils/dates');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const trackedUsers = [];
const customRoleIds = [];
const tokens = {};
let nexoon;

/** Rol temporal con permisos exactos (para probar combinaciones). */
async function customRole(slug, keys) {
  const role = await Role.create({ companyId: nexoon.id, slug: `${slug}_${randomUUID().slice(0, 6)}`, name: `${slug} ${randomUUID().slice(0, 4)}` });
  const permissions = await Permission.findAll({ where: { key: keys } });
  await RolePermission.bulkCreate(permissions.map((p) => ({ roleId: role.id, permissionId: p.id })));
  customRoleIds.push(role.id);
  return role.slug;
}

async function loginAs(roleSlug) {
  const entry = await createTestUser({ role: roleSlug });
  trackedUsers.push(entry);
  const res = await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password });
  return { token: res.body.data.accessToken, user: entry.user };
}

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  tokens.admin = (await loginAs('admin')).token; // team.manage + team.costs + audit.read
  tokens.pm = (await loginAs('project_manager')).token; // solo team.read
  tokens.finance = (await loginAs('finance')).token; // team.read + team.costs
  tokens.manager = (await loginAs(await customRole('gestor_equipo', ['team.read', 'team.manage']))).token;
  tokens.auditor = (await loginAs(await customRole('auditor', ['audit.read']))).token;
});

after(async () => {
  await Employee.destroy({ where: { companyId: nexoon.id } });
  await AuditLog.destroy({ where: { companyId: nexoon.id } });
  await removeTestUsers(trackedUsers);
  await UserRole.destroy({ where: { roleId: customRoleIds } });
  await Role.destroy({ where: { id: customRoleIds } });
  await sequelize.close();
});

const api = (method, path, who = 'admin') =>
  request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);

const doc = () => String(Math.floor(10_000_000 + Math.random() * 89_999_999));

const base = (extra = {}) => ({
  fullName: 'Carolina Ruiz',
  position: 'Desarrolladora frontend',
  employmentType: 'contractor',
  hireDate: '2026-02-01',
  ...extra,
});

/* ------------------------------------------------------------------ */

describe('Tarea 7.3 — crear colaboradores', () => {
  it('crea con costo por hora en la moneda base y audita', async () => {
    const res = await api('post', '/employees').send(base({ documentType: 'CC', documentNumber: doc(), hourlyCost: '45000' }));

    assert.equal(res.status, 201);
    assert.equal(res.body.data.hourlyCost, '45000.00');
    assert.equal(res.body.data.costCurrency, 'COP');
    assert.equal(res.body.data.status, 'active');
    assert.equal(res.body.data.endDate, null);
    assert.ok(await AuditLog.findOne({ where: { action: 'employee.created', entityId: res.body.data.id } }));
  });

  it('valida fechas, documento y formato del costo', async () => {
    const dates = await api('post', '/employees').send(base({ endDate: '2026-01-15' }));
    assert.equal(dates.status, 422);
    assert.equal(dates.body.error.details[0].field, 'endDate');

    const halfDoc = await api('post', '/employees').send(base({ documentType: 'CC' }));
    assert.equal(halfDoc.status, 422);

    for (const hourlyCost of ['45.000,50', '-10', '12.345']) {
      const res = await api('post', '/employees').send(base({ hourlyCost }));
      assert.equal(res.status, 422, `debería rechazar el costo "${hourlyCost}"`);
    }
  });

  it('no repite documento (409)', async () => {
    const number = doc();
    await api('post', '/employees').send(base({ documentType: 'CC', documentNumber: number }));
    const duplicate = await api('post', '/employees').send(base({ fullName: 'Otra persona', documentType: 'CC', documentNumber: number }));
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.error.details[0].field, 'documentNumber');
  });

  it('vincula un usuario de la empresa, solo una vez y nunca de otra empresa', async () => {
    const { user } = await loginAs('developer');

    const first = await api('post', '/employees').send(base({ userId: user.id }));
    assert.equal(first.status, 201);
    assert.equal(first.body.data.user.username, user.username);

    const second = await api('post', '/employees').send(base({ fullName: 'Duplicado', userId: user.id }));
    assert.equal(second.status, 409);
    assert.equal(second.body.error.details[0].field, 'userId');

    const other = await Company.create({ name: 'Otra', slug: `otra-${randomUUID().slice(0, 8)}` });
    const foreignUser = await User.create({ companyId: other.id, fullName: 'Ajeno', username: `ajeno.${randomUUID().slice(0, 6)}`, passwordHash: 'x'.repeat(60) });
    const foreign = await api('post', '/employees').send(base({ userId: foreignUser.id }));
    assert.equal(foreign.status, 422);
    await foreignUser.destroy({ force: true });
    await other.destroy();
  });

  it('crear exige team.manage', async () => {
    assert.equal((await api('post', '/employees', 'pm').send(base())).status, 403);
  });
});

/* ------------------------------------------------------------------ */

describe('Tarea 7.3 — costo por hora protegido', () => {
  it('sin team.costs el costo no viaja en la respuesta', async () => {
    await api('post', '/employees').send(base({ fullName: 'Visible Costo', hourlyCost: '60000' }));

    const pm = await api('get', '/employees?search=Visible%20Costo', 'pm');
    assert.equal(pm.status, 200);
    assert.ok(pm.body.data.length >= 1);
    assert.ok(pm.body.data.every((e) => !('hourlyCost' in e) && !('costCurrency' in e)));

    const finance = await api('get', '/employees?search=Visible%20Costo', 'finance');
    assert.equal(finance.body.data[0].hourlyCost, '60000.00');
  });

  it('quien gestiona el equipo sin team.costs no puede registrar ni cambiar el costo', async () => {
    const withCost = await api('post', '/employees', 'manager').send(base({ hourlyCost: '30000' }));
    assert.equal(withCost.status, 403);

    const ok = await api('post', '/employees', 'manager').send(base({ fullName: 'Sin costo' }));
    assert.equal(ok.status, 201);
    assert.ok(!('hourlyCost' in ok.body.data));

    const change = await api('patch', `/employees/${ok.body.data.id}`, 'manager').send({ hourlyCost: '30000' });
    assert.equal(change.status, 403);
  });

  it('en la auditoría el costo aparece oculto para quien no tiene team.costs', async () => {
    const created = await api('post', '/employees').send(base({ fullName: 'Costo Auditado', hourlyCost: '50000' }));
    await api('patch', `/employees/${created.body.data.id}`).send({ hourlyCost: '55000' });

    const auditor = await api('get', `/audit-logs?entityId=${created.body.data.id}`, 'auditor');
    const update = auditor.body.data.find((log) => log.action === 'employee.updated');
    assert.equal(update.oldValues.hourlyCost, '•••');
    assert.equal(update.newValues.hourlyCost, '•••');

    const admin = await api('get', `/audit-logs?entityId=${created.body.data.id}`, 'admin');
    const adminUpdate = admin.body.data.find((log) => log.action === 'employee.updated');
    assert.equal(adminUpdate.oldValues.hourlyCost, '50000.00');
    assert.equal(adminUpdate.newValues.hourlyCost, '55000');
  });

  it('un costo equivalente ("50000" vs "50000.00") no genera auditoría', async () => {
    const created = await api('post', '/employees').send(base({ fullName: 'Sin cambio', hourlyCost: '50000' }));
    await api('patch', `/employees/${created.body.data.id}`).send({ hourlyCost: '50000.00' });
    assert.equal(await AuditLog.count({ where: { action: 'employee.updated', entityId: created.body.data.id } }), 0);
  });
});

/* ------------------------------------------------------------------ */

describe('Tarea 7.3 — retiro y reingreso', () => {
  it('desactivar sin fecha usa hoy; reactivar borra la fecha de retiro', async () => {
    const created = await api('post', '/employees').send(base({ fullName: 'Retiro Prueba' }));
    const { id } = created.body.data;

    const off = await api('patch', `/employees/${id}`).send({ status: 'inactive' });
    assert.equal(off.status, 200);
    assert.equal(off.body.data.endDate, todayIn('America/Bogota'));

    const on = await api('patch', `/employees/${id}`).send({ status: 'active' });
    assert.equal(on.body.data.status, 'active');
    assert.equal(on.body.data.endDate, null);
  });

  it('no permite una fecha de ingreso posterior al retiro al editar', async () => {
    const created = await api('post', '/employees').send(base({ fullName: 'Fechas', endDate: '2026-12-31' }));
    const res = await api('patch', `/employees/${created.body.data.id}`).send({ hireDate: '2027-01-10' });
    assert.equal(res.status, 422);
  });
});

/* ------------------------------------------------------------------ */

describe('Tarea 7.3 — listado y aislamiento', () => {
  it('filtra por estado y vinculación, y busca por cargo', async () => {
    await api('post', '/employees').send(base({ fullName: 'Freelance Diseño', position: 'Diseñador UX', employmentType: 'freelance' }));

    const res = await api('get', '/employees?employmentType=freelance&status=active&search=UX', 'pm');
    assert.ok(res.body.data.length >= 1);
    assert.ok(res.body.data.every((e) => e.employmentType === 'freelance' && e.status === 'active'));
  });

  it('no permite ver ni editar colaboradores de otra empresa (404)', async () => {
    const other = await Company.create({ name: 'Otra', slug: `otra-${randomUUID().slice(0, 8)}` });
    const foreign = await Employee.create({ companyId: other.id, ...base({ fullName: 'Ajeno' }) });

    assert.equal((await api('get', `/employees/${foreign.id}`)).status, 404);
    assert.equal((await api('patch', `/employees/${foreign.id}`).send({ position: 'Mío' })).status, 404);

    await foreign.destroy();
    await other.destroy();
  });

  it('sin team.read responde 403', async () => {
    assert.equal((await api('get', '/employees', 'auditor')).status, 403);
  });
});
