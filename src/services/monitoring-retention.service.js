'use strict';

/**
 * Resumen por hora y retención del monitoreo (Fase 29, tarea 29.5).
 *
 * - `rollup` recalcula el resumen de las últimas horas (por defecto 3, incluida
 *   la actual, que se completa en la siguiente vuelta) desde el detalle. Es
 *   idempotente: correrlo varias veces da lo mismo.
 * - `purge` borra el detalle con más de 14 días y el resumen con más de 13 meses.
 * Fechas en UTC (como se guardan): las horas del resumen son horas UTC.
 */
const { sequelize } = require('../api/models');
const M = require('../constants/monitoring');

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const sqlUtc = (instant) => instant.toISOString().slice(0, 19).replace('T', ' ');
const hourStart = (instant) => new Date(Math.floor(instant.getTime() / HOUR_MS) * HOUR_MS);

async function rollup({ now = new Date(), hours = 3 } = {}) {
  const from = sqlUtc(new Date(hourStart(now).getTime() - (hours - 1) * HOUR_MS));
  const [, sites] = await sequelize.query(
    `INSERT INTO site_check_hourly (site_id, hour, company_id, checks, failures, avg_ms, max_ms)
     SELECT site_id, DATE_FORMAT(checked_at, '%Y-%m-%d %H:00:00'), company_id, COUNT(*), SUM(ok = 0),
            ROUND(AVG(CASE WHEN ok THEN response_ms END)), MAX(response_ms)
       FROM site_checks WHERE checked_at >= :from
      GROUP BY site_id, company_id, DATE_FORMAT(checked_at, '%Y-%m-%d %H:00:00')
     ON DUPLICATE KEY UPDATE checks = VALUES(checks), failures = VALUES(failures), avg_ms = VALUES(avg_ms), max_ms = VALUES(max_ms)`,
    { replacements: { from } }
  );
  const [, servers] = await sequelize.query(
    `INSERT INTO server_metrics_hourly (server_id, hour, company_id, samples, cpu_avg, cpu_max, memory_avg, memory_max, disk_max, load_avg)
     SELECT server_id, DATE_FORMAT(recorded_at, '%Y-%m-%d %H:00:00'), company_id, COUNT(*),
            ROUND(AVG(cpu_pct), 2), MAX(cpu_pct), ROUND(AVG(memory_pct), 2), MAX(memory_pct), MAX(disk_pct), ROUND(AVG(load_1), 2)
       FROM server_metrics WHERE recorded_at >= :from
      GROUP BY server_id, company_id, DATE_FORMAT(recorded_at, '%Y-%m-%d %H:00:00')
     ON DUPLICATE KEY UPDATE samples = VALUES(samples), cpu_avg = VALUES(cpu_avg), cpu_max = VALUES(cpu_max),
       memory_avg = VALUES(memory_avg), memory_max = VALUES(memory_max), disk_max = VALUES(disk_max), load_avg = VALUES(load_avg)`,
    { replacements: { from } }
  );
  return { siteRows: sites?.affectedRows ?? 0, serverRows: servers?.affectedRows ?? 0 };
}

async function purge({ now = new Date() } = {}) {
  const raw = sqlUtc(new Date(now.getTime() - M.RAW_RETENTION_DAYS * DAY_MS));
  const hourly = sqlUtc(new Date(now.getTime() - M.HOURLY_RETENTION_DAYS * DAY_MS));
  const run = async (sql, cutoff) => (await sequelize.query(sql, { replacements: { cutoff } }))[0]?.affectedRows ?? 0;
  return {
    siteChecks: await run('DELETE FROM site_checks WHERE checked_at < :cutoff', raw),
    serverMetrics: await run('DELETE FROM server_metrics WHERE recorded_at < :cutoff', raw),
    siteHourly: await run('DELETE FROM site_check_hourly WHERE hour < :cutoff', hourly),
    serverHourly: await run('DELETE FROM server_metrics_hourly WHERE hour < :cutoff', hourly),
  };
}

module.exports = { rollup, purge, hourStart };
