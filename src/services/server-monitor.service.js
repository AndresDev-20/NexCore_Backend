'use strict';

/**
 * Agente de monitoreo de los servidores (Fase 29, tarea 29.5).
 *
 * - Cada servidor tiene su propia credencial (`<monitorId>.<secreto>`): el
 *   secreto se muestra UNA vez al generarla o rotarla y se guarda solo su
 *   SHA-256. Rotar invalida la anterior; desactivar rechaza los reportes.
 * - El agente (bash + curl, cron cada 5 minutos) envía CPU, memoria, disco,
 *   carga y tiempo encendido. NexCore calcula los porcentajes y guarda la hora
 *   de llegada (no la del servidor, por si su reloj está mal).
 * - Como máximo un reporte por minuto por servidor (429 si llegan más).
 * - Sin reporte en 15 minutos → «sin reportar» y aviso; al volver, otro aviso.
 * - CPU, memoria o disco por encima del umbral durante 3 reportes seguidos
 *   (15 minutos) → un aviso por episodio; se rearma al bajar del umbral.
 * - Sin agente o sin reportes, el servidor no tiene datos: nunca se simulan.
 */
const { Op } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, Server, ServerMetric, ServerMetricHourly, ServerMonitor } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { generateSecret, hashSecret } = require('./installation-credentials.service');
const audit = require('./audit.service');
const notifications = require('./notification.service');
const M = require('../constants/monitoring');
const { byDay, rangeOf, timezoneOf } = require('./site-monitor.service');

const METRICS = [
  { key: 'cpu', field: 'cpuPct', threshold: 'cpuAlertPct', label: 'CPU' },
  { key: 'memory', field: 'memoryPct', threshold: 'memoryAlertPct', label: 'Memoria' },
  { key: 'disk', field: 'diskPct', threshold: 'diskAlertPct', label: 'Disco' },
];
const SETTINGS = ['cpuAlertPct', 'memoryAlertPct', 'diskAlertPct', 'isEnabled'];
const NO_AGENT = 'Este servidor todavía no tiene agente: genera su credencial';

const pct = (part, total) => (total > 0 ? Math.min(100, Math.max(0, (part * 100) / total)).toFixed(2) : null);
const fixed = (value, digits = 2) => (value === null || value === undefined ? null : Number(value).toFixed(digits));

/* ------------------------------ configuración ------------------------------ */

function serializeMonitor(monitor) {
  if (!monitor) return null;
  return {
    id: monitor.id,
    isEnabled: monitor.isEnabled,
    status: monitor.isEnabled ? monitor.status : 'disabled',
    statusChangedAt: monitor.statusChangedAt,
    secretHint: monitor.secretHint,
    secretRotatedAt: monitor.secretRotatedAt,
    thresholds: { cpuAlertPct: monitor.cpuAlertPct, memoryAlertPct: monitor.memoryAlertPct, diskAlertPct: monitor.diskAlertPct },
    lastReportAt: monitor.lastReportAt,
    lastReportIp: monitor.lastReportIp,
    agentVersion: monitor.agentVersion,
    reportedHostname: monitor.reportedHostname,
    alerting: METRICS.filter((m) => monitor.alertState?.[m.key]?.alerted).map((m) => m.key),
  };
}

function serializeMetric(metric) {
  if (!metric) return null;
  return {
    at: metric.recordedAt,
    cpuPct: metric.cpuPct,
    memoryPct: metric.memoryPct,
    memoryTotalMb: metric.memoryTotalMb,
    diskPct: metric.diskPct,
    diskTotalGb: metric.diskTotalGb,
    load1: metric.load1,
    load5: metric.load5,
    load15: metric.load15,
    uptimeSeconds: metric.uptimeSeconds,
  };
}

/** Comandos de instalación con la credencial recién generada (se muestran una vez). */
function installInfo(monitor, secret, apiBaseUrl) {
  const scriptUrl = `${apiBaseUrl}/monitoring/agent/nexcore-agent.sh`;
  const env = [`NEXCORE_URL=${apiBaseUrl}`, `NEXCORE_MONITOR_ID=${monitor.id}`, `NEXCORE_MONITOR_SECRET=${secret}`].join('\n');
  return {
    monitorId: monitor.id,
    secret,
    scriptUrl,
    env,
    commands: [
      'sudo useradd --system --no-create-home --shell /usr/sbin/nologin nexcore-agent 2>/dev/null || true',
      `sudo curl -fsSL ${scriptUrl} -o /usr/local/bin/nexcore-agent && sudo chmod 755 /usr/local/bin/nexcore-agent`,
      'sudo install -o nexcore-agent -g nexcore-agent -m 600 /dev/null /etc/nexcore-agent.env',
      // El secreto se pega en el editor (no en la línea de comandos, para que no quede en el historial).
      'sudo nano /etc/nexcore-agent.env   # pega las 3 líneas de configuración y guarda',
      'sudo -u nexcore-agent /usr/local/bin/nexcore-agent --test',
      "echo '*/5 * * * * nexcore-agent /usr/local/bin/nexcore-agent >/dev/null 2>&1' | sudo tee /etc/cron.d/nexcore-agent >/dev/null",
    ],
  };
}

/** Genera (o rota) la credencial del agente de un servidor. Devuelve la instalación (una vez). */
async function issueCredentials(companyId, serverId, actor, { apiBaseUrl }) {
  const secret = generateSecret();
  const monitor = await sequelize.transaction(async (transaction) => {
    const server = await findInCompany(Server, companyId, serverId, { transaction, notFoundMessage: 'Servidor no encontrado' });
    if (server.status === 'cancelled') throw AppError.conflict('El servidor está cancelado: no se puede monitorear');
    const sealed = { secretHash: hashSecret(secret), secretHint: secret.slice(-4), secretRotatedAt: new Date() };
    let current = await ServerMonitor.findOne({ where: { serverId }, transaction, lock: transaction.LOCK.UPDATE });
    const rotated = Boolean(current);
    if (current) await current.update({ ...sealed, isEnabled: true }, { transaction });
    else current = await ServerMonitor.create({ companyId, serverId, ...sealed, ...M.DEFAULT_THRESHOLDS, status: 'waiting', statusChangedAt: new Date() }, { transaction });
    await audit.record(
      { ...actor, action: rotated ? 'server_monitor.credentials_rotated' : 'server_monitor.created', entityType: 'server', entityId: serverId, newValues: { secretHint: current.secretHint } },
      transaction
    );
    return current;
  });
  return { monitor: serializeMonitor(monitor), install: installInfo(monitor, secret, apiBaseUrl) };
}

/** Umbrales y activación del agente. */
async function updateSettings(companyId, serverId, data, actor) {
  await sequelize.transaction(async (transaction) => {
    await findInCompany(Server, companyId, serverId, { transaction, notFoundMessage: 'Servidor no encontrado' });
    const monitor = await ServerMonitor.findOne({ where: { serverId, companyId }, transaction, lock: transaction.LOCK.UPDATE });
    if (!monitor) throw AppError.notFound(NO_AGENT);
    const before = Object.fromEntries(SETTINGS.map((f) => [f, monitor[f]]));
    const changes = Object.fromEntries(SETTINGS.filter((f) => data[f] !== undefined).map((f) => [f, data[f]]));
    // Con otro umbral, el episodio se evalúa de nuevo desde cero.
    if (METRICS.some((m) => changes[m.threshold] !== undefined && changes[m.threshold] !== monitor[m.threshold])) changes.alertState = null;
    await monitor.update(changes, { transaction });
    const diff = audit.diffValues(before, Object.fromEntries(SETTINGS.map((f) => [f, monitor[f]])));
    if (diff.newValues && Object.keys(diff.newValues).length) {
      await audit.record({ ...actor, action: 'server_monitor.updated', entityType: 'server', entityId: serverId, ...diff }, transaction);
    }
  });
  return forServer(companyId, serverId);
}

/* ------------------------------ consultas ------------------------------ */

/** Resumen de varias horas de métricas: promedios ponderados por reportes y máximos (porcentajes, no dinero). */
function combineMetrics(hours) {
  const samples = hours.reduce((sum, h) => sum + h.samples, 0);
  const avg = (field) => (samples ? (hours.reduce((sum, h) => sum + Number(h[field] ?? 0) * h.samples, 0) / samples).toFixed(2) : null);
  const max = (field) => {
    const values = hours.map((h) => h[field]).filter((v) => v !== null);
    return values.length ? Math.max(...values.map(Number)).toFixed(2) : null;
  };
  return { cpuAvg: avg('cpuAvg'), cpuMax: max('cpuMax'), memoryAvg: avg('memoryAvg'), memoryMax: max('memoryMax'), diskMax: max('diskMax'), loadAvg: avg('loadAvg'), samples };
}

/** Monitoreo de un servidor: agente, último reporte y serie del rango. */
async function forServer(companyId, serverId, { range = '24h' } = {}) {
  const server = await findInCompany(Server, companyId, serverId, { attributes: ['id', 'name', 'status'], notFoundMessage: 'Servidor no encontrado' });
  const monitor = await ServerMonitor.findOne({ where: { serverId, companyId } });
  const latest = monitor ? await ServerMetric.findOne({ where: { serverId }, order: [['recordedAt', 'DESC']] }) : null;
  const { from, granularity } = rangeOf(range);
  let points = [];
  if (monitor && granularity === 'raw') {
    const rows = await ServerMetric.findAll({ where: { serverId, recordedAt: { [Op.gte]: from } }, order: [['recordedAt', 'ASC']], attributes: ['recordedAt', 'cpuPct', 'memoryPct', 'diskPct', 'load1'] });
    points = rows.map((r) => ({ at: r.recordedAt, cpuPct: r.cpuPct, memoryPct: r.memoryPct, diskPct: r.diskPct, load1: r.load1 }));
  } else if (monitor) {
    const rows = await ServerMetricHourly.findAll({ where: { serverId, hour: { [Op.gte]: from } }, order: [['hour', 'ASC']], raw: true });
    points =
      granularity === 'day'
        ? byDay(rows, await timezoneOf(companyId), combineMetrics)
        : rows.map((r) => ({ at: r.hour, cpuAvg: r.cpuAvg, cpuMax: r.cpuMax, memoryAvg: r.memoryAvg, memoryMax: r.memoryMax, diskMax: r.diskMax, loadAvg: r.loadAvg, samples: r.samples }));
  }
  return { server: { id: server.id, name: server.name, status: server.status }, monitor: serializeMonitor(monitor), latest: serializeMetric(latest), range, granularity, points };
}

/** Resumen de los servidores no cancelados de la empresa (para el panel). */
async function summaries(companyId) {
  const servers = await Server.findAll({ where: tenantWhere(companyId, { status: { [Op.ne]: 'cancelled' } }), attributes: ['id', 'name', 'status'], order: [['name', 'ASC']] });
  const monitors = await ServerMonitor.findAll({ where: { companyId, serverId: servers.map((s) => s.id) } });
  const byServer = new Map(monitors.map((m) => [m.serverId, m]));
  // Último reporte de cada servidor con agente (una consulta con el índice server+fecha).
  // Último reporte de cada servidor con agente: el máximo por servidor sale del
  // índice (server_id, recorded_at) y después se leen solo esas filas.
  let latestRows = [];
  if (monitors.length) {
    const last = await ServerMetric.findAll({
      where: { serverId: monitors.map((m) => m.serverId) },
      attributes: ['serverId', [sequelize.fn('MAX', sequelize.col('recorded_at')), 'at']],
      group: ['serverId'],
      raw: true,
    });
    latestRows = last.length ? await ServerMetric.findAll({ where: { [Op.or]: last.map((l) => ({ serverId: l.serverId, recordedAt: l.at })) } }) : [];
  }
  const latest = new Map(latestRows.map((r) => [r.serverId, r]));
  return servers.map((s) => ({ id: s.id, name: s.name, status: s.status, monitor: serializeMonitor(byServer.get(s.id)), latest: serializeMetric(latest.get(s.id)) }));
}

/* ------------------------------ reportes del agente ------------------------------ */

const TOO_MANY = () => new AppError('Demasiados reportes: el agente envía uno cada 5 minutos', 429, 'TOO_MANY_REQUESTS');

/**
 * Guarda un reporte del agente. data: { agentVersion, hostname?, cpuPct,
 * memTotalKb, memAvailableKb, diskTotalKb, diskUsedKb, load1, load5, load15, uptimeSeconds }.
 */
async function receiveReport(monitor, data, { ip, now = new Date() } = {}) {
  if (monitor.lastReportAt && now - monitor.lastReportAt < M.REPORT_MIN_INTERVAL_MS) throw TOO_MANY();
  const metric = {
    companyId: monitor.companyId,
    serverId: monitor.serverId,
    recordedAt: now,
    cpuPct: fixed(Math.min(100, Math.max(0, data.cpuPct))),
    memoryPct: pct(data.memTotalKb - data.memAvailableKb, data.memTotalKb),
    memoryTotalMb: Math.round(data.memTotalKb / 1024),
    diskPct: pct(data.diskUsedKb, data.diskTotalKb),
    diskTotalGb: (data.diskTotalKb / 1048576).toFixed(2),
    load1: fixed(data.load1),
    load5: fixed(data.load5),
    load15: fixed(data.load15),
    uptimeSeconds: data.uptimeSeconds,
  };

  const alerts = [];
  let recovered = false;
  await sequelize.transaction(async (transaction) => {
    const current = await ServerMonitor.findByPk(monitor.id, { transaction, lock: transaction.LOCK.UPDATE });
    // Dos reportes simultáneos: el segundo encuentra el primero ya guardado.
    if (current.lastReportAt && now - current.lastReportAt < M.REPORT_MIN_INTERVAL_MS) throw TOO_MANY();
    await ServerMetric.create(metric, { transaction });

    const state = { ...(current.alertState ?? {}) };
    for (const m of METRICS) {
      const value = metric[m.field] === null ? null : Number(metric[m.field]);
      const previous = state[m.key] ?? { count: 0, alerted: false };
      if (value !== null && value > current[m.threshold]) {
        const count = Math.min(previous.count + 1, 1000);
        const alert = count >= M.THRESHOLD_REPORTS && !previous.alerted;
        state[m.key] = { count, alerted: previous.alerted || alert };
        if (alert) alerts.push({ ...m, value: metric[m.field], limit: current[m.threshold] });
      } else {
        state[m.key] = { count: 0, alerted: false };
      }
    }
    recovered = current.status === 'silent';
    await current.update(
      {
        lastReportAt: now,
        lastReportIp: ip?.slice(0, 45) ?? null,
        agentVersion: data.agentVersion,
        reportedHostname: data.hostname ?? null,
        status: 'reporting',
        statusChangedAt: current.status === 'reporting' ? current.statusChangedAt : now,
        alertState: state,
      },
      { transaction }
    );

    if (alerts.length || recovered) {
      const server = await Server.findByPk(monitor.serverId, { attributes: ['id', 'name'], transaction });
      const users = await notifications.usersWithPermission(monitor.companyId, 'infrastructure.manage', { transaction });
      for (const alert of alerts) {
        await notifications.notify(
          monitor.companyId,
          users,
          {
            type: 'monitoring.threshold',
            title: `${alert.label} alta en ${server.name}: ${alert.value} %`,
            body: `Lleva 15 minutos por encima del umbral de ${alert.limit} %.`,
            linkType: 'server',
            linkId: server.id,
            dedupeKey: `server:${server.id}:${alert.key}:${now.toISOString()}`,
          },
          { transaction }
        );
      }
      if (recovered) {
        await notifications.notify(
          monitor.companyId,
          users,
          {
            type: 'monitoring.server_recovered',
            title: `Servidor reportando de nuevo: ${server.name}`,
            body: 'Su agente volvió a enviar métricas.',
            linkType: 'server',
            linkId: server.id,
            dedupeKey: `server:${server.id}:reporting:${now.toISOString()}`,
          },
          { transaction }
        );
      }
    }
  });
  return { accepted: true, alerts: alerts.map((a) => a.key), recovered };
}

/** Marca «sin reportar» los agentes callados hace más de 15 minutos y avisa. Devuelve { silent }. */
async function checkSilent(now = new Date()) {
  const limit = new Date(now.getTime() - M.SERVER_SILENT_AFTER_MINUTES * 60_000);
  const monitors = await ServerMonitor.findAll({
    where: { isEnabled: true, status: 'reporting', lastReportAt: { [Op.lt]: limit } },
    include: [{ model: Server, as: 'server', attributes: ['id', 'name', 'status'] }],
  });
  let silent = 0;
  for (const monitor of monitors) {
    if (monitor.server.status === 'cancelled') continue;
    // Reserva atómica: si llegó un reporte mientras tanto, no se marca.
    const [changed] = await ServerMonitor.update(
      { status: 'silent', statusChangedAt: now },
      { where: { id: monitor.id, status: 'reporting', lastReportAt: monitor.lastReportAt } }
    );
    if (changed !== 1) continue;
    silent += 1;
    const users = await notifications.usersWithPermission(monitor.companyId, 'infrastructure.manage');
    const minutes = Math.floor((now - monitor.lastReportAt) / 60_000);
    await notifications.notify(monitor.companyId, users, {
      type: 'monitoring.server_silent',
      title: `Servidor sin reportar: ${monitor.server.name}`,
      body: `Su agente no envía métricas hace ${minutes} minutos. Puede estar apagado, sin red o con el agente detenido.`,
      linkType: 'server',
      linkId: monitor.server.id,
      dedupeKey: `server:${monitor.server.id}:silent:${monitor.lastReportAt.toISOString()}`,
    });
  }
  return { silent };
}

module.exports = { issueCredentials, updateSettings, forServer, summaries, receiveReport, checkSilent, serializeMonitor };
