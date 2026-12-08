'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

/**
 * Monitoreo (Fase 29, tarea 29.5). Las revisiones van contra servidores HTTP
 * y TLS locales levantados por la prueba (nunca contra Internet).
 */
const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { Op } = require('sequelize');
const request = require('supertest');

const app = require('../src/app');
const {
  sequelize, Company, Domain, MonitoredSite, Notification, Server, ServerMetric, ServerMetricHourly, ServerMonitor, SiteCheck, SiteCheckHourly, AuditLog,
} = require('../src/api/models');
const sites = require('../src/services/site-monitor.service');
const ssl = require('../src/services/ssl-monitor.service');
const servers = require('../src/services/server-monitor.service');
const retention = require('../src/services/monitoring-retention.service');
const { blockedReason } = require('../src/utils/network-target');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const trackedUsers = [];
const tokens = {};
const users = {};
const ids = { servers: [], domains: [] };
let nexoon;
let httpServer;
let tlsServer;
let base;
let tlsPort;
let toggle = 200;

async function loginAs(roleSlug, key) {
  const entry = await createTestUser({ role: roleSlug });
  trackedUsers.push(entry);
  users[key] = entry.user;
  const res = await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password });
  tokens[key] = res.body.data.accessToken;
}
const unique = () => randomUUID().slice(0, 6);
const api = (method, url, who) => request(app)[method](`/api/v1${url}`).set('Authorization', `Bearer ${tokens[who]}`);
const inbox = (key, where = {}) => Notification.findAll({ where: { userId: users[key].id, ...where }, order: [['createdAt', 'ASC']] });
const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  await loginAs('superadmin', 'super');
  await loginAs('developer', 'dev');
  await loginAs('sales', 'sales');

  httpServer = http.createServer((req, res) => {
    if (req.url === '/ok') return res.writeHead(200).end('ok');
    if (req.url === '/redirect') return res.writeHead(301, { Location: '/ok' }).end();
    if (req.url === '/fail') return res.writeHead(500).end('error');
    if (req.url === '/toggle') return res.writeHead(toggle).end();
    return res.writeHead(404).end();
  });
  base = `http://127.0.0.1:${await listen(httpServer)}`;

  const fixtures = path.join(__dirname, 'fixtures');
  tlsServer = https.createServer({ key: fs.readFileSync(path.join(fixtures, 'monitoring-test.key')), cert: fs.readFileSync(path.join(fixtures, 'monitoring-test.crt')) }, (req, res) => res.end('ok'));
  tlsPort = await listen(tlsServer);
});

after(async () => {
  httpServer?.closeAllConnections();
  httpServer?.close();
  tlsServer?.closeAllConnections();
  tlsServer?.close();
  const siteIds = (await MonitoredSite.findAll({ where: { companyId: nexoon.id, name: { [Op.like]: 'Prueba monitoreo%' } }, attributes: ['id'] })).map((s) => s.id);
  await Notification.destroy({ where: { [Op.or]: [{ linkId: [...siteIds, ...ids.servers, ...ids.domains] }, { userId: trackedUsers.map((t) => t.user.id) }] } });
  await SiteCheckHourly.destroy({ where: { siteId: siteIds } });
  await SiteCheck.destroy({ where: { siteId: siteIds } });
  await MonitoredSite.destroy({ where: { id: siteIds } });
  await ServerMetricHourly.destroy({ where: { serverId: ids.servers } });
  await ServerMetric.destroy({ where: { serverId: ids.servers } });
  await ServerMonitor.destroy({ where: { serverId: ids.servers } });
  await Domain.destroy({ where: { id: ids.domains } });
  await Server.destroy({ where: { id: ids.servers } });
  await AuditLog.destroy({ where: { companyId: nexoon.id, entityType: ['monitored_site', 'server'], entityId: [...siteIds, ...ids.servers] } });
  await removeTestUsers(trackedUsers);
  await sequelize.close();
});

async function newServer(extra = {}) {
  const server = await Server.create({ companyId: nexoon.id, name: `Prueba monitoreo VPS ${unique()}`, kind: 'vps', status: 'active', ...extra });
  ids.servers.push(server.id);
  return server;
}

describe('Revisión HTTP', () => {
  it('2xx y 3xx están bien (sin seguir redirecciones); 5xx, puerto cerrado o código distinto al esperado, no', async () => {
    const ok = await sites.checkUrl(`${base}/ok`);
    assert.equal(ok.ok, true);
    assert.equal(ok.statusCode, 200);
    assert.ok(Number.isInteger(ok.responseMs) && ok.responseMs >= 0);
    assert.deepEqual((({ ok: o, statusCode }) => ({ o, statusCode }))(await sites.checkUrl(`${base}/redirect`)), { o: true, statusCode: 301 });
    const fail = await sites.checkUrl(`${base}/fail`);
    assert.deepEqual([fail.ok, fail.statusCode, fail.error], [false, 500, 'Respondió 500']);
    const expected = await sites.checkUrl(`${base}/ok`, { expectedStatus: 204 });
    assert.equal(expected.error, 'Respondió 200 (se esperaba 204)');

    const closed = http.createServer();
    const port = await listen(closed);
    await new Promise((resolve) => closed.close(resolve));
    const refused = await sites.checkUrl(`http://127.0.0.1:${port}/`);
    assert.equal(refused.ok, false);
    assert.equal(refused.error, 'Rechazó la conexión (ECONNREFUSED)');
  });

  it('en producción no se revisan direcciones internas', async () => {
    for (const host of ['127.0.0.1', 'localhost', '10.0.0.5', '169.254.169.254', '192.168.1.10', '[::1]']) {
      assert.match(await blockedReason(host, { allowPrivate: false }), /dirección interna/, host);
    }
    assert.equal(await blockedReason('127.0.0.1', { allowPrivate: true }), null);
    assert.match(await blockedReason('no-existe.invalid', { allowPrivate: false }), /ENOTFOUND|resolver/);
  });
});

describe('Sitios monitoreados', () => {
  it('se crean y editan con infrastructure.manage; validan la URL y no se repiten', async () => {
    const body = { name: 'Prueba monitoreo Tienda', url: `${base}/ok#inicio`, checkIntervalMinutes: 5 };
    assert.equal((await api('post', '/monitoring/sites', 'dev').send(body)).status, 403);
    assert.equal((await api('get', '/monitoring/sites', 'sales')).status, 403);
    for (const url of ['ftp://x.co', 'no es url', 'https://usuario:clave@x.co']) {
      assert.equal((await api('post', '/monitoring/sites', 'super').send({ ...body, url })).status, 422, url);
    }
    assert.equal((await api('post', '/monitoring/sites', 'super').send({ ...body, checkIntervalMinutes: 7 })).status, 422);

    const res = await api('post', '/monitoring/sites', 'super').send(body);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const site = res.body.data;
    assert.equal(site.url, `${base}/ok`, 'sin el ancla');
    assert.equal(site.status, 'unknown');
    assert.equal(site.lastCheck, null, 'sin revisiones no hay datos');
    assert.deepEqual(site.points, []);
    assert.equal(site.stats.uptimePct, null);
    assert.equal((await api('post', '/monitoring/sites', 'super').send(body)).status, 409);

    const paused = await api('patch', `/monitoring/sites/${site.id}`, 'super').send({ isActive: false });
    assert.equal(paused.body.data.status, 'paused');
    assert.equal((await MonitoredSite.findByPk(site.id)).nextCheckAt, null);
    assert.equal((await api('post', `/monitoring/sites/${site.id}/check`, 'super')).status, 409);
    await api('patch', `/monitoring/sites/${site.id}`, 'super').send({ isActive: true });

    const checked = await api('post', `/monitoring/sites/${site.id}/check`, 'super');
    assert.equal(checked.status, 200, JSON.stringify(checked.body));
    assert.equal(checked.body.data.status, 'up');
    assert.equal(checked.body.data.lastCheck.statusCode, 200);
    assert.equal(checked.body.data.stats.uptimePct, '100.00');
    assert.equal((await api('post', `/monitoring/sites/${site.id}/check`, 'super')).status, 409, 'recién revisado');

    const list = await api('get', '/monitoring/sites', 'dev');
    assert.equal(list.status, 200);
    const row = list.body.data.find((s) => s.id === site.id);
    assert.deepEqual([row.last24h.checks, row.last24h.uptimePct], [1, '100.00']);
    assert.ok(await AuditLog.findOne({ where: { entityType: 'monitored_site', entityId: site.id, action: 'monitored_site.created' } }));
  });

  it('cae tras 2 fallos seguidos, avisa una vez y avisa al recuperarse', async () => {
    toggle = 200;
    const site = await MonitoredSite.create({ companyId: nexoon.id, name: 'Prueba monitoreo Toggle', url: `${base}/toggle`, nextCheckAt: new Date() });
    const run = async () => sites.applyResult(site.id, await sites.checkUrl(site.url));

    assert.equal((await run()).status, 'up');
    toggle = 503;
    let state = await run();
    assert.deepEqual([state.status, state.consecutiveFailures], ['up', 1], 'un fallo aislado no la tumba');
    state = await run();
    assert.equal(state.status, 'down');
    state = await run();
    assert.equal(state.consecutiveFailures, 3);
    const down = await inbox('super', { linkId: site.id });
    assert.equal(down.length, 1, 'un solo aviso por caída');
    assert.equal(down[0].type, 'monitoring.site_down');
    assert.match(down[0].body, /Respondió 503/);
    assert.equal((await inbox('dev', { linkId: site.id })).length, 0, 'solo lectura no recibe');

    toggle = 200;
    state = await run();
    assert.equal(state.status, 'up');
    const all = await inbox('super', { linkId: site.id });
    assert.deepEqual(all.map((n) => n.type), ['monitoring.site_down', 'monitoring.site_recovered']);
    const detail = await sites.detail(nexoon.id, site.id);
    assert.deepEqual([detail.stats.checks, detail.stats.failures, detail.stats.uptimePct], [5, 3, '40.00']);
    assert.equal(detail.recentFailures.length, 3);
  });

  it('la vuelta programada reserva cada sitio: dos procesos a la vez no lo revisan dos veces', async () => {
    const site = await MonitoredSite.create({ companyId: nexoon.id, name: 'Prueba monitoreo Vuelta', url: `${base}/ok?v=${unique()}`, nextCheckAt: new Date(Date.now() - 1000), checkIntervalMinutes: 5 });
    await Promise.all([sites.runDueChecks(), sites.runDueChecks()]);
    assert.equal(await SiteCheck.count({ where: { siteId: site.id } }), 1);
    await site.reload();
    assert.ok(site.nextCheckAt - Date.now() > 4 * 60_000, 'la próxima en 5 minutos');
  });

  it('candidatos: proyectos con URL de producción que no se monitorean', async () => {
    const res = await api('get', '/monitoring/sites/candidates', 'super');
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body.data));
    assert.ok(res.body.data.every((c) => /^https?:\/\//.test(c.url) && c.projectId));
  });
});

describe('Resumen por hora y retención', () => {
  it('resume por hora (idempotente), las gráficas largas lo usan y se depura lo viejo', async () => {
    const site = await MonitoredSite.create({ companyId: nexoon.id, name: 'Prueba monitoreo Historial', url: `${base}/ok?h=${unique()}` });
    const hour = new Date(Math.floor((Date.now() - 20 * 86_400_000) / 3_600_000) * 3_600_000);
    const at = (minutes) => new Date(hour.getTime() + minutes * 60_000);
    await SiteCheck.bulkCreate([
      { companyId: nexoon.id, siteId: site.id, checkedAt: at(5), ok: true, statusCode: 200, responseMs: 100 },
      { companyId: nexoon.id, siteId: site.id, checkedAt: at(10), ok: true, statusCode: 200, responseMs: 300 },
      { companyId: nexoon.id, siteId: site.id, checkedAt: at(15), ok: false, statusCode: 500, responseMs: 50 },
    ]);
    await retention.rollup({ hours: 24 * 21 });
    await retention.rollup({ hours: 24 * 21 });
    const [row] = await SiteCheckHourly.findAll({ where: { siteId: site.id } });
    assert.equal(row.hour.getTime(), hour.getTime(), 'hora UTC exacta');
    assert.deepEqual([row.checks, row.failures, row.avgMs, row.maxMs], [3, 1, 200, 300]);

    const month = await sites.detail(nexoon.id, site.id, { range: '30d' });
    assert.equal(month.granularity, 'hour');
    assert.deepEqual([month.points.length, month.stats.checks, month.stats.failures, month.stats.avgMs, month.stats.uptimePct], [1, 3, 1, 200, '66.66']);
    assert.equal((await sites.detail(nexoon.id, site.id, { range: '7d' })).points.length, 0, '7 días usa el detalle');

    await SiteCheckHourly.create({ companyId: nexoon.id, siteId: site.id, hour: new Date(Date.now() - 400 * 86_400_000), checks: 1, failures: 0 });
    const purged = await retention.purge();
    assert.ok(purged.siteChecks >= 3, 'el detalle de 20 días se borra');
    assert.ok(purged.siteHourly >= 1);
    assert.equal(await SiteCheck.count({ where: { siteId: site.id } }), 0);
    assert.equal(await SiteCheckHourly.count({ where: { siteId: site.id } }), 1, 'queda el resumen de 20 días');
  });
});

describe('Rangos largos por día', () => {
  it('90 días y 1 año se agrupan por día en la zona de la empresa (promedios ponderados)', async () => {
    const site = await MonitoredSite.create({ companyId: nexoon.id, name: 'Prueba monitoreo Días', url: `${base}/ok?d=${unique()}` });
    const server = await newServer();
    await ServerMonitor.create({ companyId: nexoon.id, serverId: server.id, secretHash: 'x'.repeat(64), secretHint: 'abcd', secretRotatedAt: new Date() });
    // Día D (40 días atrás) en UTC: 15:00 y 16:00 son 10:00 y 11:00 en Bogotá; las 03:00 del día siguiente son las 22:00 de D en Bogotá.
    const d = new Date(Date.now() - 40 * 86_400_000);
    const dayUtc = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    const hours = [15, 16, 27].map((h) => new Date(dayUtc + h * 3_600_000));
    await SiteCheckHourly.bulkCreate([
      { companyId: nexoon.id, siteId: site.id, hour: hours[0], checks: 12, failures: 0, avgMs: 100, maxMs: 150 },
      { companyId: nexoon.id, siteId: site.id, hour: hours[1], checks: 12, failures: 2, avgMs: 200, maxMs: 900 },
      { companyId: nexoon.id, siteId: site.id, hour: hours[2], checks: 12, failures: 0, avgMs: 300, maxMs: 350 },
    ]);
    await ServerMetricHourly.bulkCreate([
      { companyId: nexoon.id, serverId: server.id, hour: hours[0], samples: 12, cpuAvg: '10.00', cpuMax: '20.00', memoryAvg: '50.00', memoryMax: '55.00', diskMax: '40.00', loadAvg: '0.50' },
      { companyId: nexoon.id, serverId: server.id, hour: hours[2], samples: 4, cpuAvg: '50.00', cpuMax: '95.00', memoryAvg: '70.00', memoryMax: '80.00', diskMax: '41.00', loadAvg: '1.50' },
    ]);

    const year = await sites.detail(nexoon.id, site.id, { range: '1y' });
    assert.equal(year.granularity, 'day');
    assert.equal(year.points.length, 1, 'las 3 horas son el mismo día en Bogotá');
    const [point] = year.points;
    // Promedio ponderado por revisiones correctas: (100·12 + 200·10 + 300·12) / 34 = 200
    assert.deepEqual([point.checks, point.failures, point.avgMs, point.maxMs], [36, 2, 200, 900]);
    assert.equal(new Date(point.at).toISOString().slice(11, 16), '05:00', 'empieza a la medianoche de Bogotá');
    assert.equal(year.stats.checks, 36);
    assert.equal((await sites.detail(nexoon.id, site.id, { range: '30d' })).granularity, 'hour');

    const metrics = await servers.forServer(nexoon.id, server.id, { range: '90d' });
    assert.equal(metrics.granularity, 'day');
    assert.equal(metrics.points.length, 1);
    // CPU promedio ponderado por reportes: (10·12 + 50·4) / 16 = 20
    assert.deepEqual(
      (({ cpuAvg, cpuMax, memoryAvg, diskMax, loadAvg, samples }) => ({ cpuAvg, cpuMax, memoryAvg, diskMax, loadAvg, samples }))(metrics.points[0]),
      { cpuAvg: '20.00', cpuMax: '95.00', memoryAvg: '55.00', diskMax: '41.00', loadAvg: '0.75', samples: 16 }
    );
  });
});

describe('Agente de los servidores', () => {
  const report = (overrides = {}) => ({
    agentVersion: '1.0.0', hostname: 'vps-1', cpuPct: 12.5, memTotalKb: 4_000_000, memAvailableKb: 1_000_000, diskTotalKb: 100 * 1048576, diskUsedKb: 40 * 1048576, load1: 0.42, load5: 0.3, load15: 0.25, uptimeSeconds: 86400, ...overrides,
  });
  const send = (credential, body = report()) => request(app).post('/api/v1/monitoring/agent/report').set('Authorization', `Bearer ${credential}`).send(body);

  it('credencial propia: se muestra una vez, el secreto no se guarda, rotar invalida la anterior', async () => {
    const server = await newServer();
    assert.equal((await api('post', `/monitoring/servers/${server.id}/credentials`, 'dev')).status, 403);
    const before = await api('get', `/monitoring/servers/${server.id}`, 'dev');
    assert.equal(before.status, 200);
    assert.deepEqual([before.body.data.monitor, before.body.data.latest, before.body.data.points], [null, null, []], 'sin agente: sin datos');

    const res = await api('post', `/monitoring/servers/${server.id}/credentials`, 'super');
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.headers['cache-control'], 'no-store');
    const { install, monitor } = res.body.data;
    assert.match(install.secret, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(monitor.status, 'waiting');
    assert.equal(monitor.secretHint, install.secret.slice(-4));
    assert.match(install.env, new RegExp(`NEXCORE_MONITOR_ID=${install.monitorId}`));
    assert.ok(install.commands.every((c) => !c.includes(install.secret)), 'el secreto no va en los comandos (historial)');
    const stored = await ServerMonitor.findByPk(install.monitorId);
    assert.ok(!JSON.stringify(stored.toJSON()).includes(install.secret));
    assert.ok(!JSON.stringify((await AuditLog.findAll({ where: { entityId: server.id } })).map((a) => a.toJSON())).includes(install.secret));

    const first = `${install.monitorId}.${install.secret}`;
    const ok = await send(first);
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    const rotated = (await api('post', `/monitoring/servers/${server.id}/credentials`, 'super')).body.data.install;
    assert.equal(rotated.monitorId, install.monitorId);
    assert.equal((await send(first)).status, 401, 'la anterior ya no sirve');
    assert.equal((await send(`${install.monitorId}.${'x'.repeat(43)}`)).status, 401);
    assert.equal((await send('cualquier-cosa')).status, 401);
    assert.equal((await request(app).post('/api/v1/monitoring/agent/report').send(report())).status, 401);
  });

  it('guarda el reporte con porcentajes calculados por NexCore; uno por minuto; valida los números', async () => {
    const server = await newServer();
    const { install } = (await api('post', `/monitoring/servers/${server.id}/credentials`, 'super')).body.data;
    const credential = `${install.monitorId}.${install.secret}`;
    assert.equal((await send(credential, report({ memAvailableKb: 5_000_000 }))).status, 422);
    assert.equal((await send(credential, report({ cpuPct: 150 }))).status, 422);
    assert.equal((await send(credential, report({ hostname: 'x; rm -rf /' }))).status, 422);
    const { cpuPct, ...missing } = report();
    void cpuPct;
    assert.equal((await send(credential, missing)).status, 422);

    assert.equal((await send(credential)).status, 201);
    const again = await send(credential);
    assert.equal(again.status, 429);

    const view = (await api('get', `/monitoring/servers/${server.id}`, 'dev')).body.data;
    assert.equal(view.monitor.status, 'reporting');
    assert.equal(view.monitor.reportedHostname, 'vps-1');
    assert.deepEqual(
      [view.latest.cpuPct, view.latest.memoryPct, view.latest.memoryTotalMb, view.latest.diskPct, view.latest.diskTotalGb, view.latest.load1, view.latest.uptimeSeconds],
      ['12.50', '75.00', 3906, '40.00', '100.00', '0.42', 86400]
    );
    assert.equal(view.points.length, 1);
  });

  it('umbral sostenido 15 minutos: un aviso por episodio; se rearma al bajar', async () => {
    const server = await newServer();
    const { install } = (await api('post', `/monitoring/servers/${server.id}/credentials`, 'super')).body.data;
    let monitor = await ServerMonitor.findByPk(install.monitorId);
    let now = Date.now();
    const push = async (cpuPct) => {
      now += 5 * 60_000;
      monitor = await ServerMonitor.findByPk(install.monitorId);
      return servers.receiveReport(monitor, report({ cpuPct }), { now: new Date(now) });
    };
    assert.deepEqual((await push(95)).alerts, []);
    assert.deepEqual((await push(96)).alerts, []);
    assert.deepEqual((await push(97)).alerts, ['cpu']);
    assert.deepEqual((await push(98)).alerts, [], 'no repite');
    let notices = await inbox('super', { linkId: server.id, type: 'monitoring.threshold' });
    assert.equal(notices.length, 1);
    assert.match(notices[0].title, /^CPU alta en Prueba monitoreo VPS .*: 97.00 %$/);
    assert.equal((await api('get', `/monitoring/servers/${server.id}`, 'super')).body.data.monitor.alerting[0], 'cpu');

    await push(20);
    await push(95);
    await push(95);
    assert.deepEqual((await push(95)).alerts, ['cpu'], 'nuevo episodio');
    notices = await inbox('super', { linkId: server.id, type: 'monitoring.threshold' });
    assert.equal(notices.length, 2);

    // Umbrales: solo entre 50 y 99; cambiarlos reinicia el conteo.
    assert.equal((await api('patch', `/monitoring/servers/${server.id}`, 'super').send({ cpuAlertPct: 30 })).status, 422);
    const updated = await api('patch', `/monitoring/servers/${server.id}`, 'super').send({ cpuAlertPct: 99, diskAlertPct: 80 });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    assert.deepEqual(updated.body.data.monitor.thresholds, { cpuAlertPct: 99, memoryAlertPct: 90, diskAlertPct: 80 });
    assert.deepEqual(updated.body.data.monitor.alerting, []);
  });

  it('sin reportar 15 minutos: aviso; al volver, otro; desactivado rechaza reportes', async () => {
    const server = await newServer();
    const { install } = (await api('post', `/monitoring/servers/${server.id}/credentials`, 'super')).body.data;
    const credential = `${install.monitorId}.${install.secret}`;
    await ServerMonitor.update({ status: 'reporting', lastReportAt: new Date(Date.now() - 20 * 60_000) }, { where: { id: install.monitorId } });
    assert.ok((await servers.checkSilent()).silent >= 1);
    assert.equal((await servers.checkSilent()).silent, 0, 'no repite');
    const [silent] = await inbox('super', { linkId: server.id, type: 'monitoring.server_silent' });
    assert.match(silent.body, /hace 20 minutos/);
    assert.equal((await ServerMonitor.findByPk(install.monitorId)).status, 'silent');

    const back = await send(credential);
    assert.equal(back.status, 201);
    assert.equal(back.body.data.recovered, true);
    assert.equal((await inbox('super', { linkId: server.id, type: 'monitoring.server_recovered' })).length, 1);

    await api('patch', `/monitoring/servers/${server.id}`, 'super').send({ isEnabled: false });
    await ServerMonitor.update({ lastReportAt: new Date(Date.now() - 120_000) }, { where: { id: install.monitorId } });
    assert.equal((await send(credential)).status, 401);
    assert.equal((await api('get', `/monitoring/servers/${server.id}`, 'super')).body.data.monitor.status, 'disabled');

    const cancelled = await newServer({ status: 'cancelled', cancelledOn: '2026-12-01' });
    assert.equal((await api('post', `/monitoring/servers/${cancelled.id}/credentials`, 'super')).status, 409);
  });

  it('el script del agente es público, sin secretos, con saltos de línea de Linux y bash válido', async () => {
    const res = await request(app).get('/api/v1/monitoring/agent/nexcore-agent.sh');
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /text\/x-shellscript/);
    const script = res.text;
    assert.ok(script.startsWith('#!/usr/bin/env bash'));
    assert.ok(!script.includes('\r'));
    assert.match(script, /-H @"\$HEADERS"/, 'el secreto no va en la línea de comandos');
    const bash = spawnSync('bash', ['-n', path.join(__dirname, '..', 'agent', 'nexcore-agent.sh')], { encoding: 'utf8' });
    if (!bash.error) assert.equal(bash.status, 0, bash.stderr);
  });
});

describe('Certificados', () => {
  it('lee el certificado real de un servidor TLS (aunque no sea de confianza)', async () => {
    const cert = await ssl.readCertificate('localhost', { port: tlsPort });
    assert.equal(cert.trusted, false);
    assert.match(cert.error, /no confiable/);
    assert.equal(cert.issuer, 'NexCore Pruebas · localhost');
    assert.ok(cert.validTo > new Date(Date.now() + 365 * 86_400_000));
    const plain = http.createServer((req, res) => res.end());
    const none = await ssl.readCertificate('localhost', { port: await listen(plain) });
    plain.closeAllConnections();
    plain.close();
    assert.equal(none.validTo, null, 'un servidor sin HTTPS no tiene certificado');
    assert.ok(none.error);
  });

  it('avisa a 14 y 3 días y al vencer, una vez por certificado; al renovar, de nuevo', async () => {
    const domain = await Domain.create({ companyId: nexoon.id, name: `prueba-${unique()}.test`, status: 'active' });
    ids.domains.push(domain.id);
    const at = (days) => new Date(Date.now() + days * 86_400_000 + 3_600_000);
    const set = (days) => domain.update({ sslCheckedAt: new Date(), sslValidTo: at(days), sslIssuer: "Let's Encrypt · R11", sslTrusted: true, sslError: null });

    await set(30);
    assert.equal(ssl.sslOf(domain).state, 'ok');
    await ssl.alertIfExpiring(domain, new Date());
    assert.equal((await inbox('super', { linkId: domain.id })).length, 0);

    await set(10);
    assert.deepEqual([ssl.sslOf(domain).state, ssl.sslOf(domain).daysLeft], ['expiring', 10]);
    await ssl.alertIfExpiring(domain, new Date());
    await ssl.alertIfExpiring(domain, new Date());
    let notices = await inbox('super', { linkId: domain.id });
    assert.equal(notices.length, 1);
    assert.match(notices[0].body, /vence en 10 días \(emisor: Let's Encrypt · R11\)/);

    // Mismo certificado, a 2 días: segundo aviso.
    const twoDays = new Date(domain.sslValidTo.getTime() - 2 * 86_400_000 - 3_600_000);
    await ssl.alertIfExpiring(domain, twoDays);
    notices = await inbox('super', { linkId: domain.id });
    assert.equal(notices.length, 2);

    await set(-1);
    assert.equal(ssl.sslOf(domain).state, 'expired');
    await ssl.alertIfExpiring(domain, new Date());
    notices = await inbox('super', { linkId: domain.id });
    assert.match(notices.at(-1).title, /^Certificado vencido/);

    await set(11); // renovado (otra fecha): las alertas empiezan de nuevo
    await ssl.alertIfExpiring(domain, new Date());
    assert.equal((await inbox('super', { linkId: domain.id })).length, 4);
  });

  it('un dominio que no responde por HTTPS guarda el error y no alerta; el listado de dominios trae el estado', async () => {
    const domain = await Domain.create({ companyId: nexoon.id, name: `sin-https-${unique()}.invalid`, status: 'active' });
    ids.domains.push(domain.id);
    await ssl.checkDomain(domain);
    assert.equal(domain.sslValidTo, null);
    assert.match(domain.sslError, /ENOTFOUND|resolver/);
    assert.equal(ssl.sslOf(domain).state, 'error');
    assert.equal((await inbox('super', { linkId: domain.id })).length, 0);
    const listed = await api('get', `/domains/${domain.id}`, 'super');
    assert.equal(listed.body.data.ssl.state, 'error');
    assert.equal((await api('post', `/monitoring/domains/${domain.id}/ssl-check`, 'super')).status, 409, 'recién revisado');
  });
});

describe('Panel', () => {
  it('resume sitios, servidores y certificados reales; exige infrastructure.read', async () => {
    assert.equal((await api('get', '/monitoring/overview', 'sales')).status, 403);
    const res = await api('get', '/monitoring/overview', 'dev');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const { summary, sites: siteRows, servers: serverRows, domains } = res.body.data;
    assert.equal(summary.sites.total, siteRows.length);
    assert.equal(summary.servers.total, serverRows.length);
    assert.equal(summary.certificates.total, domains.length);
    const withAgent = serverRows.filter((s) => ids.servers.includes(s.id) && s.monitor);
    assert.ok(withAgent.length >= 3);
    assert.ok(withAgent.some((s) => s.latest?.cpuPct), 'trae el último reporte');
    assert.ok(serverRows.filter((s) => !s.monitor).every((s) => s.latest === null), 'sin agente, sin datos');
  });
});
