'use strict';

/**
 * Autenticación de los productos (API /integrations, Fase 23).
 *
 * Los productos no usan usuarios ni JWT de NexCore: envían
 * `Authorization: Bearer <NEXCORE_INSTALLATION_ID>.<NEXCORE_INSTALLATION_SECRET>`.
 * La empresa sale de la instalación (nunca de la petición).
 *
 * - Formato inválido, instalación inexistente, secreto incorrecto o
 *   instalación revocada → 401 con el mismo mensaje (no se revela cuál falló).
 * - Deja en `req.installation` la instalación (con su producto) y en
 *   `req.integration` { companyId, installationId, productId }.
 */
const AppError = require('../utils/AppError');
const { Product, ProductInstallation } = require('../api/models');
const { parseBearer, verifySecret } = require('../services/installation-credentials.service');

const INVALID = 'Credenciales de instalación inválidas';
/** Solo se actualiza «visto por última vez» si pasó este tiempo (evita escribir en cada llamada). */
const SEEN_THROTTLE_MS = 60 * 1000;

function authenticateInstallation() {
  return async function installationAuth(req, res, next) {
    try {
      const credentials = parseBearer(req.get('authorization'));
      if (!credentials) throw AppError.unauthorized(INVALID);

      const installation = await ProductInstallation.findByPk(credentials.installationId, {
        include: [{ model: Product, as: 'product', attributes: ['id', 'companyId', 'code', 'name', 'status', 'currentManifestId'] }],
      });
      if (!installation || !verifySecret(credentials.secret, installation.secretHash) || installation.status !== 'active') {
        throw AppError.unauthorized(INVALID);
      }

      const now = new Date();
      if (!installation.lastSeenAt || now - installation.lastSeenAt > SEEN_THROTTLE_MS) {
        await ProductInstallation.update({ lastSeenAt: now }, { where: { id: installation.id } });
        installation.lastSeenAt = now;
      }
      req.installation = installation;
      req.integration = { companyId: installation.companyId, installationId: installation.id, productId: installation.productId };
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

module.exports = authenticateInstallation;
