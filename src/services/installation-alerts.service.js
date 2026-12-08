'use strict';

/**
 * Avisos de conexión de las instalaciones (Fase 29, tarea 29.3).
 *
 * - Sin conexión: cada hora se revisan las instalaciones activas de
 *   producción que ya reportaron alguna vez y llevan más de
 *   INSTALLATION_OFFLINE_AFTER_MINUTES (150) sin heartbeat. Se avisa una vez
 *   por caída (la clave es la instalación + su último heartbeat) a quien tiene
 *   products.manage.
 * - Reconectada: cuando llega el heartbeat de una instalación de la que se
 *   avisó la caída, se avisa que volvió (una vez por caída).
 * Las de pruebas o desarrollo no avisan: apagarlas es normal.
 */
const { Op } = require('sequelize');
const { Company, EmailDelivery, Notification, Product, ProductInstallation } = require('../api/models');
const { INSTALLATION_OFFLINE_AFTER_MINUTES } = require('../constants/products');
const notifications = require('./notification.service');

const OFFLINE_MS = INSTALLATION_OFFLINE_AFTER_MINUTES * 60 * 1000;

const offlineKey = (installationId, lastHeartbeatAt) => `installation:${installationId}:offline:${lastHeartbeatAt.toISOString()}`;
const recoveredKey = (installationId, lastHeartbeatAt) => `installation:${installationId}:recovered:${lastHeartbeatAt.toISOString()}`;

/** "hace 3 horas", "hace 2 días" (aproximado; para el texto del aviso). */
function elapsed(from, now) {
  const hours = Math.floor((now - from) / 3_600_000);
  if (hours < 48) return `hace ${hours} ${hours === 1 ? 'hora' : 'horas'}`;
  return `hace ${Math.floor(hours / 24)} días`;
}

/** Avisa las instalaciones de una empresa que se quedaron sin conexión. Devuelve cuántas. */
async function checkOffline(companyId, now = new Date()) {
  const installations = await ProductInstallation.findAll({
    where: { companyId, status: 'active', environment: 'production', lastHeartbeatAt: { [Op.lt]: new Date(now.getTime() - OFFLINE_MS) } },
    include: [{ model: Product, as: 'product', attributes: ['name'] }],
    attributes: ['id', 'name', 'lastHeartbeatAt'],
  });
  if (installations.length === 0) return 0;
  const users = await notifications.usersWithPermission(companyId, 'products.manage');
  let alerted = 0;
  for (const installation of installations) {
    const created = await notifications.notify(companyId, users, {
      type: 'installation.offline',
      title: `Instalación sin conexión: ${installation.product.name} · ${installation.name}`,
      body: `No reporta desde ${elapsed(installation.lastHeartbeatAt, now)}. Revisa que el producto esté funcionando y pueda llegar a NexCore.`,
      linkType: 'product_installation',
      linkId: installation.id,
      dedupeKey: offlineKey(installation.id, installation.lastHeartbeatAt),
    });
    if (created > 0) alerted += 1;
  }
  return alerted;
}

/** Todas las empresas activas (proceso de cada hora). Devuelve { offline }. */
async function checkAllOffline(now = new Date()) {
  const companies = await Company.findAll({ where: { status: 'active' }, attributes: ['id'] });
  let offline = 0;
  for (const company of companies) offline += await checkOffline(company.id, now);
  return { offline };
}

/**
 * Tras un heartbeat: si la instalación venía sin conexión y se avisó su caída
 * (en la bandeja o por correo), avisa que volvió. previousHeartbeatAt: el
 * heartbeat anterior a este.
 */
async function notifyIfRecovered(installation, previousHeartbeatAt, now = new Date()) {
  if (!previousHeartbeatAt || installation.environment !== 'production') return false;
  if (now - previousHeartbeatAt <= OFFLINE_MS) return false;
  const key = offlineKey(installation.id, previousHeartbeatAt);
  const [inApp, byEmail] = await Promise.all([
    Notification.count({ where: { companyId: installation.companyId, dedupeKey: key } }),
    EmailDelivery.count({ where: { companyId: installation.companyId, dedupeKey: key } }),
  ]);
  if (inApp + byEmail === 0) return false;
  const product = await Product.findByPk(installation.productId, { attributes: ['name'] });
  const users = await notifications.usersWithPermission(installation.companyId, 'products.manage');
  await notifications.notify(installation.companyId, users, {
    type: 'installation.recovered',
    title: `Instalación reconectada: ${product?.name ?? 'Producto'} · ${installation.name}`,
    body: `Volvió a reportar. Su reporte anterior fue ${elapsed(previousHeartbeatAt, now)}.`,
    linkType: 'product_installation',
    linkId: installation.id,
    dedupeKey: recoveredKey(installation.id, previousHeartbeatAt),
  });
  return true;
}

module.exports = { checkOffline, checkAllOffline, notifyIfRecovered, offlineKey };
