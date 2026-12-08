'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

/**
 * Aislamiento entre empresas, barrido general (Fase 30, tarea 30.1).
 *
 * Una segunda empresa con su propio superadministrador (que pasa todos los
 * permisos) recorre TODAS las rutas:
 * - consultas sin identificador (listados, resúmenes, dashboard, reportes):
 *   la respuesta no puede contener nada de Nexoon (sus datos llevan una marca
 *   y se buscan también sus identificadores);
 * - rutas con identificador, con identificadores REALES de Nexoon: nunca 2xx
 *   con datos de Nexoon, y los cambios nunca se aplican;
 * - ninguna ruta responde 500.
 * Complementa las pruebas de aislamiento de cada módulo.
 */
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const bcrypt = require('bcrypt');
const request = require('supertest');

const app = require('../src/app');
const m = require('../src/api/models');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const MARK = `NEXPRIV${randomUUID().slice(0, 6)}`;
const trackedUsers = [];
const fx = {};
let nexoon;
let other;
let otherUser;
let otherToken;
let nexoonToken;

/** Rutas recorridas (el mismo recorrido que tests/route-security.test.js). */
function routes() {
  const out = [];
  const walk = (stack, prefix) => {
    for (const layer of stack) {
      if (layer.route) for (const method of Object.keys(layer.route.methods)) out.push({ method, path: `${prefix}${layer.route.path}`, names: layer.route.stack.map((l) => l.name) });
      else if (layer.handle?.stack) walk(layer.handle.stack, prefix + (layer.rawPath === '/' ? '' : (layer.rawPath ?? '')));
    }
  };
  walk(app.router.stack, '');
  // Sin las públicas ni las de máquinas (no son de usuarios de una empresa).
  return out.filter((r) => !/\/(health|auth\/(login|refresh|logout)|integrations|monitoring\/agent)\b/.test(r.path));
}

/** Segmento anterior a un parámetro → registro de Nexoon que se usa como identificador. */
const PARAM_TARGET = {
  clients: 'client', contacts: 'contact', activities: 'activity', projects: 'project', 'project-milestones': 'milestone', tasks: 'task',
  employees: 'employee', 'time-entries': 'timeEntry', vendors: 'vendor', receivables: 'receivable', servers: 'server', domains: 'domain',
  'infrastructure-services': 'infraService', contracts: 'contract', events: 'event', products: 'product', sites: 'site', users: 'user', roles: 'role',
};
const SAMPLE = { key: 'income', entityType: 'client', code: 'COP', currencyCode: 'COP' };

function concrete(path) {
  const segments = path.split('/');
  return segments
    .map((seg, i) => {
      if (!seg.startsWith(':')) return seg;
      const name = seg.slice(1);
      if (SAMPLE[name]) return SAMPLE[name];
      const target = PARAM_TARGET[segments[i - 1]];
      return (target && fx[target]) || randomUUID();
    })
    .join('/');
}

before(async () => {
  nexoon = await m.Company.findOne({ where: { slug: 'nexoon' } });
  const superN = await createTestUser({ role: 'superadmin' });
  trackedUsers.push(superN);
  nexoonToken = (await request(app).post('/api/v1/auth/login').send({ identifier: superN.user.username, password: superN.password })).body.data.accessToken;

  // Empresa B, completa como la deja el seeder: preferencias, moneda base y su superadministrador.
  other = await m.Company.create({ name: 'Empresa B de prueba', slug: `empresa-b-${randomUUID().slice(0, 8)}` });
  await m.CompanySetting.create({ companyId: other.id });
  await m.CompanyCurrency.create({ companyId: other.id, currencyCode: 'COP', isActive: true });
  const role = await m.Role.create({ companyId: other.id, slug: 'superadmin', name: 'Superadministrador', isSystem: true });
  const password = 'Prueba-B-12345';
  otherUser = await m.User.create({ companyId: other.id, fullName: 'Admin B', username: `admin.b.${randomUUID().slice(0, 6)}`, email: `b.${randomUUID().slice(0, 6)}@empresa-b.test`, passwordHash: await bcrypt.hash(password, 4), status: 'active', mustChangePassword: false });
  await m.UserRole.create({ userId: otherUser.id, roleId: role.id });
  const login = await request(app).post('/api/v1/auth/login').send({ identifier: otherUser.username, password });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  otherToken = login.body.data.accessToken;
  fx.roleB = role.id;

  // Datos de Nexoon con la marca en sus nombres.
  const c = nexoon.id;
  const category = await m.Category.findOne({ where: { companyId: c, type: 'income' } });
  fx.client = (await m.Client.create({ companyId: c, name: `${MARK} Cliente`, type: 'company', status: 'client' })).id;
  fx.contact = (await m.ClientContact.create({ companyId: c, clientId: fx.client, fullName: `${MARK} Contacto`, isPrimary: true })).id;
  fx.activity = (await m.ClientActivity.create({ companyId: c, clientId: fx.client, type: 'note', subject: `${MARK} Nota`, completedAt: new Date() })).id;
  fx.project = (await m.Project.create({ companyId: c, code: `P-${randomUUID().slice(0, 6)}`, name: `${MARK} Proyecto`, category: 'other', currencyCode: 'COP', clientId: fx.client, productionUrl: `https://${MARK.toLowerCase()}.example.com` })).id;
  fx.milestone = (await m.ProjectMilestone.create({ companyId: c, projectId: fx.project, title: `${MARK} Entrega`, dueDate: '2027-03-01' })).id;
  fx.employee = (await m.Employee.create({ companyId: c, fullName: `${MARK} Colaborador`, position: 'Dev', employmentType: 'employee', hireDate: '2026-01-01' })).id;
  fx.task = (await m.Task.create({ companyId: c, projectId: fx.project, title: `${MARK} Tarea`, dueDate: '2027-03-02', assigneeEmployeeId: fx.employee })).id;
  fx.timeEntry = (await m.TimeEntry.create({ companyId: c, employeeId: fx.employee, projectId: fx.project, workDate: '2026-12-01', minutes: 60, billable: true, description: `${MARK} horas` })).id;
  fx.vendor = (await m.Vendor.create({ companyId: c, name: `${MARK} Proveedor` })).id;
  fx.receivable = (
    await m.Receivable.create({
      companyId: c, clientId: fx.client, categoryId: category.id, concept: `${MARK} Cuota`, issueDate: '2026-12-01', dueDate: '2026-12-20', currencyCode: 'COP',
      subtotal: '1000.00', total: '1000.00', status: 'issued', code: `CXC-${randomUUID().slice(0, 6)}`, exchangeRate: '1.000000', totalBase: '1000.00',
    })
  ).id;
  fx.contract = (await m.Contract.create({ companyId: c, code: `CTR-${randomUUID().slice(0, 6)}`, clientId: fx.client, title: `${MARK} Contrato`, type: 'support', status: 'active', startDate: '2026-01-01', endDate: '2027-12-31' })).id;
  fx.server = (await m.Server.create({ companyId: c, name: `${MARK} VPS`, kind: 'vps', status: 'active' })).id;
  fx.domain = (await m.Domain.create({ companyId: c, name: `${MARK.toLowerCase()}.co`, status: 'active' })).id;
  fx.infraService = (await m.InfrastructureService.create({ companyId: c, name: `${MARK} Servicio`, type: 'saas' })).id;
  fx.product = (await m.Product.create({ companyId: c, code: `p${randomUUID().slice(0, 6)}`, name: `${MARK} Producto` })).id;
  fx.site = (await m.MonitoredSite.create({ companyId: c, name: `${MARK} Sitio`, url: `https://${MARK.toLowerCase()}.example.com/` })).id;
  fx.user = superN.user.id;
  fx.role = (await m.Role.findOne({ where: { companyId: c, slug: 'developer' } })).id;
  const event = await request(app)
    .post('/api/v1/calendar/events')
    .set('Authorization', `Bearer ${nexoonToken}`)
    .send({ title: `${MARK} Evento`, type: 'reminder', visibility: 'company', allDay: true, startDate: '2026-12-15' });
  assert.equal(event.status, 201, JSON.stringify(event.body));
  fx.event = event.body.data.id;
});

after(async () => {
  const c = nexoon.id;
  await m.AuditLog.destroy({ where: { companyId: [c, other.id], [m.Sequelize.Op.or]: [{ entityId: Object.values(fx).map(String) }, { userId: otherUser.id }] } });
  await m.CalendarEvent.destroy({ where: { id: fx.event } });
  await m.MonitoredSite.destroy({ where: { id: fx.site } });
  await m.Product.destroy({ where: { id: fx.product } });
  await m.InfrastructureService.destroy({ where: { id: fx.infraService } });
  await m.Domain.destroy({ where: { id: fx.domain } });
  await m.Server.destroy({ where: { id: fx.server } });
  await m.Contract.destroy({ where: { id: fx.contract } });
  await m.Receivable.destroy({ where: { id: fx.receivable } });
  await m.Vendor.destroy({ where: { id: fx.vendor } });
  await m.TimeEntry.destroy({ where: { id: fx.timeEntry } });
  await m.Task.destroy({ where: { id: fx.task } });
  await m.Employee.destroy({ where: { id: fx.employee } });
  await m.ProjectMilestone.destroy({ where: { id: fx.milestone } });
  await m.Project.destroy({ where: { id: fx.project } });
  await m.ClientActivity.destroy({ where: { id: fx.activity } });
  await m.ClientContact.destroy({ where: { id: fx.contact } });
  await m.Client.destroy({ where: { id: fx.client } });
  await m.RefreshToken.destroy({ where: { userId: otherUser.id } });
  await m.UserRole.destroy({ where: { userId: otherUser.id } });
  await m.User.destroy({ where: { id: otherUser.id }, force: true });
  await m.Role.destroy({ where: { id: fx.roleB } });
  await m.CompanyCurrency.destroy({ where: { companyId: other.id } });
  await m.CompanySetting.destroy({ where: { companyId: other.id } });
  await m.Company.destroy({ where: { id: other.id } });
  await removeTestUsers(trackedUsers);
  await m.sequelize.close();
});

const call = (route, path, token) => request(app)[route.method](path).set('Authorization', `Bearer ${token}`).send({});
const leaks = (res) => {
  const text = JSON.stringify(res.body ?? '') + (typeof res.text === 'string' ? res.text : '');
  return text.includes(MARK) || Object.values(fx).some((id) => id !== fx.roleB && text.includes(id));
};

describe('Aislamiento entre empresas (barrido de todas las rutas)', () => {
  it('los datos de Nexoon existen y Nexoon los ve (control)', async () => {
    const res = await request(app).get('/api/v1/clients').query({ search: MARK }).set('Authorization', `Bearer ${nexoonToken}`);
    assert.equal(res.status, 200);
    assert.ok(JSON.stringify(res.body).includes(MARK));
  });

  it('las consultas de la otra empresa no devuelven nada de Nexoon ni fallan con 500', async () => {
    const problems = [];
    let checked = 0;
    for (const route of routes().filter((r) => r.method === 'get')) {
      const res = await call(route, concrete(route.path), otherToken);
      checked += 1;
      if (res.status >= 500) problems.push(`${route.path} → ${res.status} ${res.body?.error?.message ?? ''}`);
      else if (leaks(res)) problems.push(`${route.path} → ${res.status} CON DATOS DE NEXOON`);
    }
    assert.deepEqual(problems, []);
    assert.ok(checked > 100, `solo ${checked} consultas`);
  });

  it('con identificadores de Nexoon, la otra empresa nunca lee ni cambia nada', async () => {
    const before = await snapshot();
    const problems = [];
    for (const route of routes().filter((r) => r.method !== 'get' && r.path.includes(':'))) {
      const path = concrete(route.path);
      if (!Object.values(fx).some((id) => path.includes(id))) continue; // solo las que usan un registro real de Nexoon
      const res = await call(route, path, otherToken);
      if (res.status >= 500) problems.push(`${route.method.toUpperCase()} ${route.path} → ${res.status}`);
      else if (res.status < 300) problems.push(`${route.method.toUpperCase()} ${route.path} → ${res.status} (aceptó un registro de Nexoon)`);
      else if (leaks(res)) problems.push(`${route.method.toUpperCase()} ${route.path} → ${res.status} CON DATOS DE NEXOON`);
    }
    assert.deepEqual(problems, []);
    assert.deepEqual(await snapshot(), before, 'ningún registro de Nexoon cambió');
  });
});

/** updatedAt de los registros de Nexoon (para detectar cualquier cambio). */
async function snapshot() {
  const pairs = [
    ['client', m.Client], ['contact', m.ClientContact], ['activity', m.ClientActivity], ['project', m.Project], ['milestone', m.ProjectMilestone],
    ['task', m.Task], ['employee', m.Employee], ['timeEntry', m.TimeEntry], ['vendor', m.Vendor], ['receivable', m.Receivable], ['contract', m.Contract],
    ['server', m.Server], ['domain', m.Domain], ['infraService', m.InfrastructureService], ['product', m.Product], ['site', m.MonitoredSite], ['event', m.CalendarEvent],
  ];
  const out = {};
  for (const [key, Model] of pairs) {
    const row = await Model.findByPk(fx[key], { paranoid: false });
    out[key] = row ? `${row.updatedAt?.toISOString?.() ?? ''}|${row.deletedAt ?? ''}|${row.archivedAt ?? ''}|${row.status ?? ''}` : 'BORRADO';
  }
  return out;
}
