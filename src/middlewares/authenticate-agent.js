'use strict';

/**
 * Autenticación del agente de monitoreo (Fase 29). El agente envía
 * `Authorization: Bearer <NEXCORE_MONITOR_ID>.<NEXCORE_MONITOR_SECRET>`.
 * La empresa y el servidor salen de la credencial, nunca de la petición.
 * Formato inválido, credencial inexistente o incorrecta, agente desactivado o
 * servidor cancelado → 401 con el mismo mensaje. Deja `req.monitor`.
 */
const AppError = require('../utils/AppError');
const { Server, ServerMonitor } = require('../api/models');
const { parseBearer, verifySecret } = require('../services/installation-credentials.service');

const INVALID = 'Credenciales del agente inválidas';

function authenticateAgent() {
  return async function agentAuth(req, res, next) {
    try {
      const credentials = parseBearer(req.get('authorization'));
      if (!credentials) throw AppError.unauthorized(INVALID);
      const monitor = await ServerMonitor.findByPk(credentials.installationId, { include: [{ model: Server, as: 'server', attributes: ['id', 'status'] }] });
      if (!monitor || !verifySecret(credentials.secret, monitor.secretHash) || !monitor.isEnabled || monitor.server?.status === 'cancelled') {
        throw AppError.unauthorized(INVALID);
      }
      req.monitor = monitor;
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

module.exports = authenticateAgent;
