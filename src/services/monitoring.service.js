'use strict';

/**
 * Panel de monitoreo (Fase 29, tarea 29.5): estado de sitios, servidores y
 * certificados de la empresa, con un resumen. Solo datos reales: sin
 * revisiones o sin agente, el elemento aparece «sin datos».
 */
const { Domain } = require('../api/models');
const { tenantWhere } = require('../utils/tenant');
const sites = require('./site-monitor.service');
const servers = require('./server-monitor.service');
const ssl = require('./ssl-monitor.service');

async function overview(companyId, now = new Date()) {
  const [siteRows, serverRows, domains] = await Promise.all([
    sites.list(companyId),
    servers.summaries(companyId),
    Domain.findAll({ where: tenantWhere(companyId, { status: 'active' }), attributes: ['id', 'name', 'sslCheckedAt', 'sslValidTo', 'sslIssuer', 'sslTrusted', 'sslError'], order: [['name', 'ASC']] }),
  ]);
  const domainRows = domains.map((d) => ({ id: d.id, name: d.name, ssl: ssl.sslOf(d, now) }));
  const count = (rows, predicate) => rows.filter(predicate).length;
  return {
    summary: {
      sites: { total: siteRows.length, up: count(siteRows, (s) => s.status === 'up'), down: count(siteRows, (s) => s.status === 'down'), unknown: count(siteRows, (s) => s.status === 'unknown') },
      servers: {
        total: serverRows.length,
        reporting: count(serverRows, (s) => s.monitor?.status === 'reporting'),
        silent: count(serverRows, (s) => s.monitor?.status === 'silent'),
        waiting: count(serverRows, (s) => s.monitor?.status === 'waiting'),
        withoutAgent: count(serverRows, (s) => !s.monitor || s.monitor.status === 'disabled'),
        alerting: count(serverRows, (s) => s.monitor?.alerting.length > 0),
      },
      certificates: {
        total: domainRows.length,
        ok: count(domainRows, (d) => d.ssl?.state === 'ok'),
        expiring: count(domainRows, (d) => d.ssl?.state === 'expiring'),
        problems: count(domainRows, (d) => ['expired', 'untrusted', 'error'].includes(d.ssl?.state)),
        unchecked: count(domainRows, (d) => !d.ssl),
      },
    },
    sites: siteRows,
    servers: serverRows,
    domains: domainRows,
  };
}

module.exports = { overview };
