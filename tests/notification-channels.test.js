'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

/**
 * Preferencias de avisos, canal de correo y avisos de conexión de las
 * instalaciones (Fase 29, tarea 29.3). El SMTP es un transporte falso: nunca
 * se conecta a un servidor real.
 */
const { describe, it, after, before, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Op } = require('sequelize');
const request = require('supertest');

const app = require('../src/app');
const {
  sequelize, Company, Client, EmailDelivery, Employee, Notification, NotificationPreference, Product, ProductInstallation, ProductManifest, ProductPlan, ProductTenant, Project, ProjectMember, Task, AuditLog, User,
} = require('../src/api/models');
const email = require('../src/services/email.service');
const notifications = require('../src/services/notification.service');
const installationAlerts = require('../src/services/installation-alerts.service');
const integration = require('../src/services/integration.service');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const trackedUsers = [];
const tokens = {};
const users = {};
const ids = { products: [] };
let nexoon;

/** Transporte SMTP falso: guarda lo enviado; `fail` decide si el próximo envío falla. */
const outbox = [];
let fail = null;
const fakeTransport = {
  async sendMail(message) {
    if (fail) {
      const error = Object.assign(new Error(fail.message ?? 'falló'), fail);
      throw error;
    }
    outbox.push(message);
    return { messageId: `<${randomUUID()}@nexcore.test>` };
  },
};

async function loginAs(roleSlug, key, options = {}) {
  const entry = await createTestUser({ role: roleSlug, ...options });
  trackedUsers.push(entry);
  users[key] = entry.user;
  const res = await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password });
  tokens[key] = res.body.data.accessToken;
}
const suffix = () => randomUUID().slice(0, 6);
const api = (method, path, who) => request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);
const mails = (key, where = {}) => EmailDelivery.findAll({ where: { userId: users[key].id, ...where }, order: [['createdAt', 'ASC']] });
const inbox = (key, where = {}) => Notification.findAll({ where: { userId: users[key].id, ...where } });

before(async () => {
  email.setTransportForTests(fakeTransport);
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  await loginAs('superadmin', 'super');
  await loginAs('project_manager', 'pm');
  await loginAs('developer', 'dev');
  await loginAs('finance', 'fin');
  const dev = await Employee.create({ companyId: nexoon.id, userId: users.dev.id, fullName: 'Dev Canales', position: 'Dev', employmentType: 'employee', hireDate: '2026-01-01' });
  const client = await Client.create({ companyId: nexoon.id, name: `Cliente canales ${suffix()}`, type: 'company', status: 'client' });
  const project = await Project.create({ companyId: nexoon.id, code: `C-${suffix()}`, name: 'Proyecto canales', category: 'other', currencyCode: 'COP' });
  await ProjectMember.create({ companyId: nexoon.id, projectId: project.id, employeeId: dev.id, joinedAt: '2026-01-01' });
  Object.assign(ids, { dev: dev.id, client: client.id, project: project.id });
});

beforeEach(() => {
  outbox.length = 0;
  fail = null;
});

after(async () => {
  email.setTransportForTests(null);
  const installations = await ProductInstallation.findAll({ where: { productId: ids.products }, attributes: ['id'] });
  const installationIds = installations.map((i) => i.id);
  const alertKeys = { [Op.or]: installationIds.map((id) => ({ [Op.like]: `installation:${id}:%` })) };
  if (installationIds.length) {
    await Notification.destroy({ where: { dedupeKey: alertKeys } });
    await EmailDelivery.destroy({ where: { dedupeKey: alertKeys } });
  }
  await EmailDelivery.destroy({ where: { userId: trackedUsers.map((t) => t.user.id) } });
  await NotificationPreference.destroy({ where: { userId: trackedUsers.map((t) => t.user.id) } });
  await Notification.destroy({ where: { userId: trackedUsers.map((t) => t.user.id) } });
  await ProductTenant.destroy({ where: { installationId: installationIds } });
  await ProductInstallation.destroy({ where: { productId: ids.products } });
  await ProductPlan.destroy({ where: { productId: ids.products } });
  await Product.update({ currentManifestId: null }, { where: { id: ids.products } });
  await ProductManifest.destroy({ where: { productId: ids.products } });
  await Product.destroy({ where: { id: ids.products } });
  await Task.destroy({ where: { projectId: ids.project } });
  await ProjectMember.destroy({ where: { projectId: ids.project } });
  await Project.destroy({ where: { id: ids.project } });
  await Client.destroy({ where: { id: ids.client } });
  await Employee.destroy({ where: { id: ids.dev } });
  await AuditLog.destroy({ where: { companyId: nexoon.id, entityType: ['task', 'product', 'product_installation'], userId: trackedUsers.map((t) => t.user.id) } });
  await removeTestUsers(trackedUsers);
  await sequelize.close();
});

describe('Preferencias de avisos', () => {
  it('cada usuario ve solo los tipos que puede recibir, con sus valores por defecto', async () => {
    const dev = await api('get', '/notifications/preferences', 'dev');
    assert.equal(dev.status, 200, JSON.stringify(dev.body));
    assert.equal(dev.body.data.emailAvailable, true);
    assert.equal(dev.body.data.emailAddress, users.dev.email);
    assert.deepEqual(dev.body.data.types.map((t) => t.type), ['task.assigned', 'task.commented', 'task.due_soon', 'calendar.invited']);
    assert.ok(dev.body.data.types.every((t) => t.inApp === true && t.email === false && t.groupLabel === 'Tareas y calendario'));

    const fin = (await api('get', '/notifications/preferences', 'fin')).body.data.types;
    const overdue = fin.find((t) => t.type === 'finance.overdue');
    assert.deepEqual([overdue.inApp, overdue.email, overdue.defaults], [true, true, { inApp: true, email: true }]);
    assert.ok(!fin.some((t) => t.type.startsWith('installation.')), 'Finanzas no administra productos');

    const all = (await api('get', '/notifications/preferences', 'super')).body.data.types;
    assert.ok(all.some((t) => t.type === 'installation.offline' && t.email === true), 'el superadministrador ve todos');
  });

  it('guarda solo lo que difiere del valor por defecto y rechaza tipos ajenos o repetidos', async () => {
    const save = (preferences, who = 'dev') => api('put', '/notifications/preferences', who).send({ preferences });

    const res = await save([{ type: 'task.assigned', inApp: false, email: true }]);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const assigned = res.body.data.types.find((t) => t.type === 'task.assigned');
    assert.deepEqual([assigned.inApp, assigned.email], [false, true]);
    assert.equal(await NotificationPreference.count({ where: { userId: users.dev.id } }), 1);

    // Volver al valor por defecto borra la fila.
    assert.equal((await save([{ type: 'task.assigned', inApp: true, email: false }])).status, 200);
    assert.equal(await NotificationPreference.count({ where: { userId: users.dev.id } }), 0);

    const foreign = await save([{ type: 'finance.overdue', inApp: false, email: false }]);
    assert.equal(foreign.status, 422);
    assert.match(JSON.stringify(foreign.body), /no disponible/);
    assert.equal((await save([{ type: 'nada.raro', inApp: true, email: true }])).status, 422);
    const repeated = await save([{ type: 'task.due_soon', inApp: false, email: false }, { type: 'task.due_soon', inApp: true, email: true }]);
    assert.equal(repeated.status, 422);
    assert.equal((await save([{ type: 'task.due_soon', inApp: 'no', email: false }])).status, 422);
    assert.equal((await save([])).status, 422);
    assert.equal(await NotificationPreference.count({ where: { userId: users.dev.id } }), 0, 'lo rechazado no guarda nada');
    assert.equal((await request(app).get('/api/v1/notifications/preferences')).status, 401);
  });
});

describe('Canal de correo', () => {
  it('respeta las preferencias: solo correo, solo bandeja, o ambos', async () => {
    await NotificationPreference.create({ companyId: nexoon.id, userId: users.dev.id, type: 'task.assigned', inApp: false, email: true });
    const res = await api('post', '/tasks', 'pm').send({ projectId: ids.project, title: 'Canal: diseñar <correo> & "aviso"', assigneeEmployeeId: ids.dev });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const taskId = res.body.data.id;

    assert.equal((await inbox('dev', { linkId: taskId })).length, 0, 'no llega a la bandeja');
    const [mail] = await mails('dev');
    assert.equal(mail.status, 'pending');
    assert.equal(mail.toEmail, users.dev.email);
    assert.equal(mail.notificationType, 'task.assigned');
    assert.match(mail.subject, /^\[NexCore\] /);
    assert.equal(mail.linkUrl, `http://localhost:5173/tasks/${taskId}`);
    assert.match(mail.bodyText, /^Hola Usuario de prueba/);
    assert.match(mail.bodyText, /\/notifications\/preferences/);

    const result = await email.processPending();
    assert.equal(result.sent, 1);
    assert.equal(outbox.length, 1);
    const [message] = outbox;
    assert.equal(message.to, users.dev.email);
    assert.equal(message.text, mail.bodyText);
    assert.ok(message.html.includes('&lt;correo&gt; &amp; &quot;aviso&quot;'), 'el HTML escapa el título');
    assert.ok(!message.html.includes('<correo>'));
    assert.ok(message.html.includes(`href="http://localhost:5173/tasks/${taskId}"`));
    await mail.reload();
    assert.deepEqual([mail.status, mail.attempts, mail.lastError], ['sent', 1, null]);
    assert.ok(mail.sentAt && mail.messageId);

    // Sin preferencia: solo la bandeja (task.assigned no va por correo por defecto).
    await NotificationPreference.destroy({ where: { userId: users.dev.id } });
    const second = await api('post', '/tasks', 'pm').send({ projectId: ids.project, title: 'Canal: segunda', assigneeEmployeeId: ids.dev });
    assert.equal((await inbox('dev', { linkId: second.body.data.id })).length, 1);
    assert.equal((await mails('dev')).length, 1, 'no se creó otro correo');
  });

  it('los tipos importantes van por correo por defecto; con clave, una sola vez', async () => {
    const payload = { type: 'license.suspended', title: 'Licencia suspendida: NexPrueba', body: 'Pago vencido', linkType: 'license', linkId: randomUUID(), dedupeKey: `test:${randomUUID()}` };
    assert.equal(await notifications.notify(nexoon.id, [users.fin.id], payload), 1);
    assert.equal(await notifications.notify(nexoon.id, [users.fin.id], payload), 0);
    const sent = await mails('fin', { dedupeKey: payload.dedupeKey });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].linkUrl, `http://localhost:5173/products/licenses/${payload.linkId}`);

    // Solo correo: repetir el aviso tampoco duplica el correo (índice único por usuario y clave).
    await NotificationPreference.create({ companyId: nexoon.id, userId: users.fin.id, type: 'finance.overdue', inApp: false, email: true });
    const overdue = { type: 'finance.overdue', title: 'Venció CXC-1', dedupeKey: `test:${randomUUID()}` };
    await notifications.notify(nexoon.id, [users.fin.id], overdue);
    await notifications.notify(nexoon.id, [users.fin.id], overdue);
    assert.equal((await mails('fin', { dedupeKey: overdue.dedupeKey })).length, 1);
    assert.equal((await inbox('fin', { dedupeKey: overdue.dedupeKey })).length, 0);
  });

  it('si la acción se revierte no sale el correo; sin correo o inactivo, no se encola', async () => {
    const dedupeKey = `test:${randomUUID()}`;
    await assert.rejects(
      sequelize.transaction(async (transaction) => {
        await notifications.notify(nexoon.id, [users.fin.id], { type: 'finance.overdue', title: 'Revertido', dedupeKey }, { transaction });
        throw new Error('la acción falló');
      }),
      /la acción falló/
    );
    assert.equal(await EmailDelivery.count({ where: { dedupeKey } }), 0);

    await User.update({ email: null }, { where: { id: users.fin.id } });
    await notifications.notify(nexoon.id, [users.fin.id], { type: 'finance.overdue', title: 'Sin correo', dedupeKey: `test:${randomUUID()}` });
    await User.update({ email: users.fin.email, status: 'inactive' }, { where: { id: users.fin.id } });
    await notifications.notify(nexoon.id, [users.fin.id], { type: 'finance.overdue', title: 'Inactivo', dedupeKey: `test:${randomUUID()}` });
    await User.update({ status: 'active' }, { where: { id: users.fin.id } });
    assert.equal(await EmailDelivery.count({ where: { userId: users.fin.id, subject: { [Op.like]: '%Sin correo%' } } }), 0);
    assert.equal(await EmailDelivery.count({ where: { userId: users.fin.id, subject: { [Op.like]: '%Inactivo%' } } }), 0);
  });

  it('reintenta a 1, 5, 30 y 120 minutos y falla al agotar; un rechazo definitivo falla de una vez', async () => {
    await email.processPending(); // lo pendiente de las pruebas anteriores
    const dedupeKey = `test:${randomUUID()}`;
    await notifications.notify(nexoon.id, [users.super.id], { type: 'license.suspended', title: 'Reintentos', dedupeKey });
    const [mail] = await EmailDelivery.findAll({ where: { dedupeKey } });

    // Como lo informa nodemailer real con el puerto cerrado.
    fail = { code: 'ESOCKET', message: 'connect ECONNREFUSED 127.0.0.1:2599' };
    let now = new Date();
    for (const [index, minutes] of [1, 5, 30, 120].entries()) {
      // Antes de su turno no se intenta.
      assert.deepEqual(await email.processPending({ now: new Date(now.getTime() - 1000) }), { sent: 0, retried: 0, failed: 0 });
      assert.equal((await email.processPending({ now })).retried, 1);
      await mail.reload();
      assert.equal(mail.attempts, index + 1);
      assert.equal(mail.lastError, 'No se pudo conectar con el servidor de correo (ECONNREFUSED)');
      const wait = mail.nextAttemptAt - mail.lastAttemptAt;
      assert.equal(wait, minutes * 60_000);
      now = new Date(mail.nextAttemptAt.getTime());
    }
    assert.equal((await email.processPending({ now })).failed, 1);
    await mail.reload();
    assert.deepEqual([mail.status, mail.attempts, mail.nextAttemptAt], ['failed', 5, null]);

    // 550 (buzón inexistente): definitivo. 535 de autenticación: se reintenta.
    const rejected = `test:${randomUUID()}`;
    await notifications.notify(nexoon.id, [users.super.id], { type: 'license.suspended', title: 'Rechazado', dedupeKey: rejected });
    fail = { code: 'EENVELOPE', responseCode: 550, message: '550 No such user' };
    assert.equal((await email.processPending()).failed, 1);
    const [bad] = await EmailDelivery.findAll({ where: { dedupeKey: rejected } });
    assert.deepEqual([bad.status, bad.attempts, bad.lastError], ['failed', 1, 'El servidor de correo rechazó el destinatario (550)']);

    const auth = `test:${randomUUID()}`;
    await notifications.notify(nexoon.id, [users.super.id], { type: 'license.suspended', title: 'Autenticación', dedupeKey: auth });
    fail = { code: 'EAUTH', responseCode: 535, message: 'Invalid login' };
    assert.equal((await email.processPending()).retried, 1);
    const [authMail] = await EmailDelivery.findAll({ where: { dedupeKey: auth } });
    assert.equal(authMail.status, 'pending');
    assert.match(authMail.lastError, /usuario o la contraseña \(535\)/);
    fail = null;
    assert.equal((await email.processPending({ now: authMail.nextAttemptAt })).sent, 1);
  });

  it('dos procesos a la vez no envían dos veces el mismo correo', async () => {
    const dedupeKey = `test:${randomUUID()}`;
    await notifications.notify(nexoon.id, [users.super.id], { type: 'license.suspended', title: 'Concurrencia', dedupeKey });
    const [a, b] = await Promise.all([email.processPending(), email.processPending()]);
    assert.equal(a.sent + b.sent, 1);
    assert.equal(outbox.filter((m) => m.subject.includes('Concurrencia')).length, 1);
  });

  it('correo de prueba: se envía a la propia dirección, con pausa de un minuto', async () => {
    const res = await api('post', '/notifications/preferences/test-email', 'pm');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.data, { status: 'sent', error: null, to: users.pm.email });
    assert.equal(outbox.length, 1);
    assert.equal(outbox[0].subject, '[NexCore] Correo de prueba');

    const again = await api('post', '/notifications/preferences/test-email', 'pm');
    assert.equal(again.status, 409);
    assert.match(again.body.error.message, /menos de un minuto/);

    fail = { code: 'EAUTH', responseCode: 535 };
    const failing = await api('post', '/notifications/preferences/test-email', 'fin');
    assert.equal(failing.status, 200);
    assert.equal(failing.body.data.status, 'pending');
    assert.match(failing.body.data.error, /rechazó el usuario o la contraseña/);
  });

  it('con el correo apagado no se encola nada y la prueba responde 409', async () => {
    email.setTransportForTests(null);
    try {
      assert.equal(email.isEnabled(), false);
      const dedupeKey = `test:${randomUUID()}`;
      assert.equal(await notifications.notify(nexoon.id, [users.super.id], { type: 'license.suspended', title: 'Apagado', dedupeKey }), 1, 'la bandeja sigue funcionando');
      assert.equal(await EmailDelivery.count({ where: { dedupeKey } }), 0);
      assert.equal((await api('get', '/notifications/preferences', 'super')).body.data.emailAvailable, false);
      const res = await api('post', '/notifications/preferences/test-email', 'super');
      assert.equal(res.status, 409);
      assert.match(res.body.error.message, /SMTP_HOST/);
    } finally {
      email.setTransportForTests(fakeTransport);
    }
  });
});

describe('Instalaciones sin conexión', () => {
  async function newInstallation(environment) {
    const code = `canal${suffix()}`;
    const product = (await api('post', '/products', 'super').send({ code, name: `NexCanal ${code}` })).body.data;
    ids.products.push(product.id);
    const res = await api('post', '/installations', 'super').send({ productId: product.id, name: `Inst ${suffix()}`, baseUrl: 'https://canal.cliente.co', tenancy: 'single', environment });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return ProductInstallation.findByPk(res.body.data.installation.id, { include: [{ model: Product, as: 'product' }] });
  }

  it('avisa una vez por caída a quien administra productos y avisa al volver', async () => {
    const installation = await newInstallation('production');
    const staging = await newInstallation('staging');
    const never = await newInstallation('production'); // nunca reportó: no es una caída

    const threeHoursAgo = new Date(Date.now() - 3 * 3_600_000);
    await ProductInstallation.update({ lastHeartbeatAt: threeHoursAgo }, { where: { id: [installation.id, staging.id] } });

    assert.ok((await installationAlerts.checkOffline(nexoon.id)) >= 1);
    const [offline] = await inbox('super', { linkId: installation.id, type: 'installation.offline' });
    assert.ok(offline, 'el superadministrador recibe el aviso');
    assert.match(offline.title, /^Instalación sin conexión: NexCanal/);
    assert.match(offline.body, /hace 3 horas/);
    assert.equal(offline.linkType, 'product_installation');
    const [mail] = await mails('super', { dedupeKey: installationAlerts.offlineKey(installation.id, threeHoursAgo) });
    assert.ok(mail, 'y por correo (valor por defecto)');
    assert.equal(mail.linkUrl, `http://localhost:5173/products/installations/${installation.id}`);
    assert.equal((await inbox('super', { linkId: staging.id })).length, 0, 'pruebas no avisa');
    assert.equal((await inbox('super', { linkId: never.id })).length, 0);
    assert.equal((await inbox('dev', { linkId: installation.id })).length, 0, 'sin products.manage no recibe');

    // Otra revisión: no repite.
    await installationAlerts.checkOffline(nexoon.id);
    assert.equal((await inbox('super', { linkId: installation.id })).length, 1);

    // Vuelve a reportar: aviso de reconexión (una vez).
    const fresh = await ProductInstallation.findByPk(installation.id, { include: [{ model: Product, as: 'product' }] });
    await integration.heartbeat(fresh, { productVersion: '1.0.0', environment: 'production', tenants: [{ tenantRef: 'default' }] });
    const [recovered] = await inbox('super', { linkId: installation.id, type: 'installation.recovered' });
    assert.ok(recovered);
    assert.match(recovered.body, /Su reporte anterior fue hace 3 horas/);
    const reloaded = await ProductInstallation.findByPk(installation.id, { include: [{ model: Product, as: 'product' }] });
    await integration.heartbeat(reloaded, { productVersion: '1.0.0', environment: 'production' });
    assert.equal((await inbox('super', { linkId: installation.id, type: 'installation.recovered' })).length, 1);
  });

  it('un heartbeat tras una pausa corta, o sin aviso previo de caída, no avisa reconexión', async () => {
    const installation = await newInstallation('production');
    // Larga pausa pero nunca se avisó la caída (la revisión no alcanzó a correr).
    await ProductInstallation.update({ lastHeartbeatAt: new Date(Date.now() - 4 * 3_600_000) }, { where: { id: installation.id } });
    const loaded = await ProductInstallation.findByPk(installation.id, { include: [{ model: Product, as: 'product' }] });
    await integration.heartbeat(loaded, { productVersion: '1.0.0', environment: 'production' });
    assert.equal((await inbox('super', { linkId: installation.id })).length, 0);
  });
});
