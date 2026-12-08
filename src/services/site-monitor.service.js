'use strict';

/**
 * Sitios monitoreados (Fase 29, tarea 29.5): disponibilidad HTTP y tiempo de
 * respuesta de las URL de producción, revisadas por el propio NexCore.
 *
 * Reglas:
 * - Una revisión es un GET sin seguir redirecciones, con 10 s de límite. Está
 *   bien si responde 2xx o 3xx (o exactamente `expectedStatus`, si se fijó).
 * - Un sitio queda «caído» tras 2 fallos seguidos (un tropiezo aislado no
 *   alerta) y «arriba» con el primer acierto. Al caer y al recuperarse se
 *   avisa a quien tiene infrastructure.manage (una vez por cambio).
 * - En producción no se revisan direcciones internas (ver utils/network-target).
 * - Cada revisión se guarda 14 días; después queda el resumen por hora (13 meses).
 * - Nada se inventa: un sitio sin revisiones muestra «sin datos».
 */
const { Op, UniqueConstraintError } = require('sequelize');
const config = require('../config/env');
const AppError = require('../utils/AppError');
const { sequelize, Company, MonitoredSite, Project, Server, SiteCheck, SiteCheckHourly } = require('../api/models');
const { startOfDayIn } = require('../utils/dates');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { blockedReason } = require('../utils/network-target');
const { networkError } = require('../utils/network-errors');
const audit = require('./audit.service');
const notifications = require('./notification.service');
const M = require('../constants/monitoring');

const NOT_FOUND = 'Sitio no encontrado';
const FIELDS = ['name', 'url', 'projectId', 'serverId', 'checkIntervalMinutes', 'expectedStatus', 'isActive'];
const invalid = (field, message) => AppError.validation([{ field, location: 'body', message }]);

/* ------------------------------ revisión ------------------------------ */

/** Revisa una URL. Devuelve { ok, statusCode, responseMs, error }. */
async function checkUrl(url, { expectedStatus = null } = {}) {
  const target = new URL(url);
  const blocked = await blockedReason(target.hostname, { allowPrivate: config.monitoring.allowPrivateTargets });
  if (blocked) return { ok: false, statusCode: null, responseMs: null, error: blocked };
  const started = performance.now();
  try {
    const response = await fetch(target, {
      method: 'GET',
      redirect: 'manual',
      headers: { 'User-Agent': 'NexCore-Monitor/1', Accept: '*/*' },
      signal: AbortSignal.timeout(M.CHECK_TIMEOUT_MS),
    });
    const responseMs = Math.round(performance.now() - started);
    await response.body?.cancel?.().catch(() => {});
    const status = response.status;
    const ok = expectedStatus ? status === expectedStatus : status >= 200 && status < 400;
    const error = ok ? null : expectedStatus ? `Respondió ${status} (se esperaba ${expectedStatus})` : `Respondió ${status}`;
    return { ok, statusCode: status, responseMs, error };
  } catch (error) {
    const timedOut = error.name === 'TimeoutError';
    return { ok: false, statusCode: null, responseMs: null, error: timedOut ? `Sin respuesta en ${M.CHECK_TIMEOUT_MS / 1000} s` : networkError(error) };
  }
}

const siteLabel = (site) => `${site.name} (${new URL(site.url).host})`;

/**
 * Guarda el resultado de una revisión y actualiza el estado del sitio (con el
 * sitio bloqueado). Avisa si cayó o se recuperó. Devuelve el sitio.
 */
async function applyResult(siteId, result, now = new Date()) {
  return sequelize.transaction(async (transaction) => {
    const site = await MonitoredSite.findByPk(siteId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!site) return null;
    await SiteCheck.create(
      { companyId: site.companyId, siteId: site.id, checkedAt: now, ok: result.ok, statusCode: result.statusCode, responseMs: result.responseMs, error: result.error?.slice(0, 300) ?? null },
      { transaction }
    );
    const failures = result.ok ? 0 : Math.min(site.consecutiveFailures + 1, 255);
    let status = site.status;
    if (result.ok) status = 'up';
    else if (failures >= M.SITE_DOWN_AFTER_FAILURES) status = 'down';
    const previous = site.status;
    const changed = status !== previous;
    await site.update(
      {
        consecutiveFailures: failures,
        status,
        statusChangedAt: changed ? now : site.statusChangedAt,
        lastCheckedAt: now,
        lastStatusCode: result.statusCode,
        lastResponseMs: result.responseMs,
        lastError: result.error?.slice(0, 300) ?? null,
      },
      { transaction }
    );

    if (changed && (status === 'down' || previous === 'down')) {
      const users = await notifications.usersWithPermission(site.companyId, 'infrastructure.manage', { transaction });
      const down = status === 'down';
      await notifications.notify(
        site.companyId,
        users,
        {
          type: down ? 'monitoring.site_down' : 'monitoring.site_recovered',
          title: `${down ? 'Sitio caído' : 'Sitio recuperado'}: ${siteLabel(site)}`.slice(0, 200),
          body: down ? `${result.error ?? 'No respondió'}. Falló ${failures} revisiones seguidas.` : `Volvió a responder (${result.statusCode}, ${result.responseMs} ms).`,
          linkType: 'monitored_site',
          linkId: site.id,
          dedupeKey: `site:${site.id}:${status}:${now.toISOString()}`,
        },
        { transaction }
      );
    }
    return site;
  });
}

/** Reserva atómica de un sitio para revisarlo: false si otro proceso ya lo tomó. */
async function claim(site, now) {
  const [claimed] = await MonitoredSite.update(
    { nextCheckAt: new Date(now.getTime() + site.checkIntervalMinutes * 60_000) },
    { where: { id: site.id, isActive: true, nextCheckAt: site.nextCheckAt } }
  );
  return claimed === 1;
}

/** Revisa los sitios cuyo turno llegó (de todas las empresas). Devuelve { checked, up, down }. */
async function runDueChecks({ now = new Date(), limit = 100 } = {}) {
  const due = await MonitoredSite.findAll({
    where: { isActive: true, [Op.or]: [{ nextCheckAt: null }, { nextCheckAt: { [Op.lte]: now } }] },
    order: [['nextCheckAt', 'ASC']],
    limit,
  });
  const claimed = [];
  for (const site of due) if (await claim(site, now)) claimed.push(site);
  const totals = { checked: 0, up: 0, down: 0 };
  for (let i = 0; i < claimed.length; i += M.SITE_CHECK_CONCURRENCY) {
    const batch = claimed.slice(i, i + M.SITE_CHECK_CONCURRENCY);
    const results = await Promise.all(batch.map(async (site) => applyResult(site.id, await checkUrl(site.url, { expectedStatus: site.expectedStatus }))));
    for (const site of results.filter(Boolean)) {
      totals.checked += 1;
      if (site.status === 'up') totals.up += 1;
      if (site.status === 'down') totals.down += 1;
    }
  }
  return totals;
}

/* ------------------------------ formato ------------------------------ */

/** Porcentaje de disponibilidad con 2 decimales, sin redondear hacia arriba (99,999 → "99.99"). */
function uptimePct(checks, failures) {
  if (!checks) return null;
  return (Math.floor(((checks - failures) * 10000) / checks) / 100).toFixed(2);
}

function serialize(site, stats) {
  return {
    id: site.id,
    name: site.name,
    url: site.url,
    project: site.project ? { id: site.project.id, code: site.project.code, name: site.project.name } : null,
    server: site.server ? { id: site.server.id, name: site.server.name } : null,
    isActive: site.isActive,
    checkIntervalMinutes: site.checkIntervalMinutes,
    expectedStatus: site.expectedStatus,
    status: site.isActive ? site.status : 'paused',
    statusChangedAt: site.statusChangedAt,
    consecutiveFailures: site.consecutiveFailures,
    lastCheck: site.lastCheckedAt
      ? { at: site.lastCheckedAt, statusCode: site.lastStatusCode, responseMs: site.lastResponseMs, error: site.lastError }
      : null,
    ...(stats !== undefined ? { last24h: stats ?? { checks: 0, failures: 0, uptimePct: null, avgMs: null } } : {}),
  };
}

const include = [
  { model: Project, as: 'project', attributes: ['id', 'code', 'name'] },
  { model: Server, as: 'server', attributes: ['id', 'name'] },
];

/** Disponibilidad de las últimas 24 horas por sitio (del detalle). */
async function last24hStats(siteIds, now = new Date()) {
  if (siteIds.length === 0) return new Map();
  const rows = await SiteCheck.findAll({
    where: { siteId: siteIds, checkedAt: { [Op.gte]: new Date(now.getTime() - 86_400_000) } },
    attributes: [
      'siteId',
      [sequelize.fn('COUNT', sequelize.col('id')), 'checks'],
      [sequelize.literal('SUM(ok = 0)'), 'failures'],
      [sequelize.literal('ROUND(AVG(CASE WHEN ok THEN response_ms END))'), 'avgMs'],
    ],
    group: ['siteId'],
    raw: true,
  });
  return new Map(
    rows.map((r) => {
      const checks = Number(r.checks);
      const failures = Number(r.failures);
      return [r.siteId, { checks, failures, uptimePct: uptimePct(checks, failures), avgMs: r.avgMs === null ? null : Number(r.avgMs) }];
    })
  );
}

/* ------------------------------ consultas ------------------------------ */

/** Sitios de la empresa (caídos primero), con su disponibilidad de 24 h. */
async function list(companyId, filters = {}) {
  const where = tenantWhere(companyId);
  if (filters.projectId) where.projectId = filters.projectId;
  if (filters.serverId) where.serverId = filters.serverId;
  if (!filters.includeInactive) where.isActive = true;
  const sites = await MonitoredSite.findAll({ where, include, order: [['name', 'ASC']], limit: 500 });
  const stats = await last24hStats(sites.map((s) => s.id));
  const rank = { down: 0, unknown: 1, up: 2, paused: 3 };
  return sites
    .map((site) => serialize(site, stats.get(site.id) ?? null))
    .sort((a, b) => rank[a.status] - rank[b.status] || a.name.localeCompare(b.name, 'es'));
}

/** Proyectos con URL de producción que todavía no se monitorean. */
async function candidates(companyId) {
  const [projects, sites] = await Promise.all([
    Project.findAll({ where: tenantWhere(companyId, { archivedAt: null, productionUrl: { [Op.ne]: null } }), attributes: ['id', 'code', 'name', 'productionUrl'], order: [['name', 'ASC']] }),
    MonitoredSite.findAll({ where: tenantWhere(companyId), attributes: ['url'] }),
  ]);
  const monitored = new Set(sites.map((s) => normalizeUrl(s.url)));
  return projects
    .filter((p) => /^https?:\/\//i.test(p.productionUrl) && !monitored.has(normalizeUrl(p.productionUrl)))
    .map((p) => ({ projectId: p.id, code: p.code, name: p.name, url: normalizeUrl(p.productionUrl) }));
}

/** Rango → { from, granularity }: hasta 7 días el detalle, hasta 30 por hora y más, por día. */
function rangeOf(range, now = new Date()) {
  const days = M.RANGES[range] ?? 1;
  const granularity = days <= M.RAW_MAX_DAYS ? 'raw' : days <= M.HOUR_MAX_DAYS ? 'hour' : 'day';
  return { days, from: new Date(now.getTime() - days * 86_400_000), granularity };
}

/** Zona horaria de la empresa (para agrupar por día). */
async function timezoneOf(companyId) {
  const company = await Company.findByPk(companyId, { attributes: ['timezone'] });
  return company?.timezone || 'America/Bogota';
}

/**
 * Agrupa filas por hora en días de la zona de la empresa. `combine(rows)`
 * resume las horas de un día. Devuelve [{ at: inicio del día, ...resumen }].
 */
function byDay(rows, timeZone, combine) {
  // Un solo formateador para todas las filas (crear uno por fila es lento con 8 760 horas).
  const dayOf = new Intl.DateTimeFormat('en-CA', { timeZone });
  const days = new Map();
  for (const row of rows) {
    const day = dayOf.format(row.hour);
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(row);
  }
  return [...days.entries()].map(([day, hours]) => ({ at: startOfDayIn(day, timeZone), ...combine(hours) }));
}

/** Resumen de varias horas de revisiones de un sitio (promedio ponderado por las correctas). */
function combineChecks(hours) {
  let checks = 0;
  let failures = 0;
  let msSum = 0;
  let msCount = 0;
  let maxMs = null;
  for (const h of hours) {
    checks += h.checks;
    failures += h.failures;
    if (h.avgMs !== null) {
      msSum += h.avgMs * (h.checks - h.failures);
      msCount += h.checks - h.failures;
    }
    if (h.maxMs !== null) maxMs = Math.max(maxMs ?? 0, h.maxMs);
  }
  return { checks, failures, avgMs: msCount ? Math.round(msSum / msCount) : null, maxMs };
}

/** Ficha: el sitio, la serie del rango, sus totales y los últimos fallos (14 días). */
async function detail(companyId, id, { range = '24h' } = {}) {
  const site = await findInCompany(MonitoredSite, companyId, id, { include, notFoundMessage: NOT_FOUND });
  const { from, granularity } = rangeOf(range);
  let points;
  let checks = 0;
  let failures = 0;
  let msSum = 0;
  let msCount = 0;
  if (granularity === 'raw') {
    const rows = await SiteCheck.findAll({ where: { siteId: id, checkedAt: { [Op.gte]: from } }, order: [['checkedAt', 'ASC']], attributes: ['checkedAt', 'ok', 'statusCode', 'responseMs'] });
    points = rows.map((r) => ({ at: r.checkedAt, ok: r.ok, statusCode: r.statusCode, responseMs: r.responseMs }));
    for (const r of rows) {
      checks += 1;
      if (!r.ok) failures += 1;
      else if (r.responseMs !== null) {
        msSum += r.responseMs;
        msCount += 1;
      }
    }
  } else {
    const rows = await SiteCheckHourly.findAll({ where: { siteId: id, hour: { [Op.gte]: from } }, order: [['hour', 'ASC']], raw: true });
    points =
      granularity === 'day'
        ? byDay(rows, await timezoneOf(companyId), combineChecks)
        : rows.map((r) => ({ at: r.hour, checks: r.checks, failures: r.failures, avgMs: r.avgMs, maxMs: r.maxMs }));
    for (const r of rows) {
      checks += r.checks;
      failures += r.failures;
      if (r.avgMs !== null) {
        msSum += r.avgMs * (r.checks - r.failures);
        msCount += r.checks - r.failures;
      }
    }
  }
  const recentFailures = await SiteCheck.findAll({
    where: { siteId: id, ok: false },
    order: [['checkedAt', 'DESC']],
    limit: 20,
    attributes: ['checkedAt', 'statusCode', 'error'],
  });
  return {
    ...serialize(site),
    range,
    granularity,
    points,
    stats: { checks, failures, uptimePct: uptimePct(checks, failures), avgMs: msCount ? Math.round(msSum / msCount) : null },
    recentFailures: recentFailures.map((f) => ({ at: f.checkedAt, statusCode: f.statusCode, error: f.error })),
  };
}

/* ------------------------------ cambios ------------------------------ */

/** URL normalizada: esquema y host en minúsculas, sin anclas. */
function normalizeUrl(raw) {
  try {
    const url = new URL(String(raw).trim());
    url.hash = '';
    return url.toString();
  } catch {
    return String(raw).trim();
  }
}

async function assertRelations(companyId, data) {
  if (data.projectId) {
    const project = await Project.findOne({ where: tenantWhere(companyId, { id: data.projectId }), attributes: ['id', 'archivedAt'] });
    if (!project) throw invalid('projectId', 'El proyecto no existe');
  }
  if (data.serverId) {
    const server = await Server.findOne({ where: tenantWhere(companyId, { id: data.serverId }), attributes: ['id', 'status'] });
    if (!server) throw invalid('serverId', 'El servidor no existe');
  }
}

const snapshot = (site) => Object.fromEntries(FIELDS.map((f) => [f, site[f] ?? null]));
const duplicate = () => AppError.conflict('Esa URL ya se monitorea');

async function create(companyId, data, actor) {
  await assertRelations(companyId, data);
  try {
    const site = await sequelize.transaction(async (transaction) => {
      const created = await MonitoredSite.create(
        {
          companyId,
          name: data.name,
          url: normalizeUrl(data.url),
          projectId: data.projectId ?? null,
          serverId: data.serverId ?? null,
          checkIntervalMinutes: data.checkIntervalMinutes ?? 5,
          expectedStatus: data.expectedStatus ?? null,
          isActive: true,
          nextCheckAt: new Date(), // la primera revisión, en la próxima vuelta (cada minuto)
        },
        { transaction }
      );
      await audit.record({ ...actor, action: 'monitored_site.created', entityType: 'monitored_site', entityId: created.id, newValues: snapshot(created) }, transaction);
      return created;
    });
    return detail(companyId, site.id);
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw duplicate();
    throw error;
  }
}

async function update(companyId, id, data, actor) {
  await assertRelations(companyId, data);
  try {
    await sequelize.transaction(async (transaction) => {
      const site = await findInCompany(MonitoredSite, companyId, id, { transaction, lock: transaction.LOCK.UPDATE, notFoundMessage: NOT_FOUND });
      const before = snapshot(site);
      const changes = {};
      for (const field of FIELDS) if (data[field] !== undefined) changes[field] = field === 'url' ? normalizeUrl(data[field]) : data[field];
      const urlChanged = changes.url !== undefined && changes.url !== site.url;
      // Otra URL es otro sitio: su historial de estado empieza de nuevo.
      if (urlChanged) Object.assign(changes, { status: 'unknown', consecutiveFailures: 0, statusChangedAt: null, nextCheckAt: new Date() });
      if (changes.isActive === true && !site.isActive) Object.assign(changes, { nextCheckAt: new Date(), status: 'unknown', consecutiveFailures: 0 });
      if (changes.isActive === false) changes.nextCheckAt = null;
      await site.update(changes, { transaction });
      const diff = audit.diffValues(before, snapshot(site));
      if (diff.newValues && Object.keys(diff.newValues).length) {
        await audit.record({ ...actor, action: 'monitored_site.updated', entityType: 'monitored_site', entityId: site.id, ...diff }, transaction);
      }
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw duplicate();
    throw error;
  }
  return detail(companyId, id);
}

/** Revisión inmediata (botón «Revisar ahora»). 409 si se revisó hace menos de 10 s. */
async function checkNow(companyId, id) {
  const site = await findInCompany(MonitoredSite, companyId, id, { notFoundMessage: NOT_FOUND });
  if (!site.isActive) throw AppError.conflict('El sitio está pausado: actívalo para revisarlo');
  if (site.lastCheckedAt && Date.now() - site.lastCheckedAt < 10_000) throw AppError.conflict('Se revisó hace un momento. Espera unos segundos.');
  await applyResult(site.id, await checkUrl(site.url, { expectedStatus: site.expectedStatus }));
  return detail(companyId, id);
}

module.exports = { checkUrl, applyResult, runDueChecks, list, candidates, detail, create, update, checkNow, uptimePct, rangeOf, normalizeUrl, byDay, timezoneOf };
