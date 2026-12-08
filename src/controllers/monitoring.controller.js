'use strict';

/** Monitoreo (Fase 29, tarea 29.5). */
const config = require('../config/env');
const monitoring = require('../services/monitoring.service');
const sites = require('../services/site-monitor.service');
const servers = require('../services/server-monitor.service');
const ssl = require('../services/ssl-monitor.service');
const { actorFromRequest } = require('../services/audit.service');
const { sendSuccess, sendCreated } = require('../utils/response');

/** URL pública de la API tal como la ve quien llama (detrás de Nginx, con TRUST_PROXY). */
const apiBaseUrl = (req) => `${req.protocol}://${req.get('host')}${config.app.apiPrefix}`;

const company = (req) => req.auth.companyId;

module.exports = {
  overview: async (req, res) => sendSuccess(res, await monitoring.overview(company(req))),
  listSites: async (req, res) => sendSuccess(res, await sites.list(company(req), req.validated)),
  candidates: async (req, res) => sendSuccess(res, await sites.candidates(company(req))),
  showSite: async (req, res) => sendSuccess(res, await sites.detail(company(req), req.validated.id, { range: req.validated.range })),
  createSite: async (req, res) => sendCreated(res, await sites.create(company(req), req.validated, actorFromRequest(req))),
  updateSite: async (req, res) => sendSuccess(res, await sites.update(company(req), req.validated.id, req.validated, actorFromRequest(req))),
  checkSite: async (req, res) => sendSuccess(res, await sites.checkNow(company(req), req.validated.id)),
  showServer: async (req, res) => sendSuccess(res, await servers.forServer(company(req), req.validated.serverId, { range: req.validated.range })),
  issueCredentials: async (req, res) => {
    res.set('Cache-Control', 'no-store'); // el secreto se muestra una sola vez
    return sendCreated(res, await servers.issueCredentials(company(req), req.validated.serverId, actorFromRequest(req), { apiBaseUrl: apiBaseUrl(req) }));
  },
  updateServer: async (req, res) => sendSuccess(res, await servers.updateSettings(company(req), req.validated.serverId, req.validated, actorFromRequest(req))),
  checkDomain: async (req, res) => sendSuccess(res, await ssl.checkNow(company(req), req.validated.domainId)),
  agentReport: async (req, res) => sendCreated(res, await servers.receiveReport(req.monitor, req.validated, { ip: req.ip })),
};
