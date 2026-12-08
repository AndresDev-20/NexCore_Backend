'use strict';

/**
 * Catálogo de avisos (Fase 29, tarea 29.3).
 *
 * Cada tipo: grupo, nombre y descripción para las preferencias, el permiso con
 * el que el usuario puede llegar a recibirlo (null = cualquiera: tareas e
 * invitaciones van a personas concretas) y sus canales por defecto.
 *
 * Por defecto todos llegan a la bandeja y, por correo, solo los que exigen
 * actuar pronto (cobro vencido, licencia suspendida, instalación sin conexión,
 * sitio caído, servidor sin reportar, umbral superado, certificado por vencer).
 * Cada usuario puede cambiarlo; sin preferencia guardada valen estos valores.
 */

const CHANNELS = Object.freeze(['in_app', 'email']);

const NOTIFICATION_GROUPS = Object.freeze({
  tasks: 'Tareas y calendario',
  finance: 'Finanzas',
  contracts: 'Contratos',
  infrastructure: 'Infraestructura',
  products: 'Productos y licencias',
  monitoring: 'Monitoreo',
});

const NOTIFICATION_TYPES = Object.freeze({
  'task.assigned': { group: 'tasks', label: 'Tarea asignada', description: 'Cuando te asignan una tarea.', permission: null, email: false },
  'task.commented': { group: 'tasks', label: 'Comentario en una tarea', description: 'Cuando comentan una tarea tuya o en la que participas.', permission: null, email: false },
  'task.due_soon': { group: 'tasks', label: 'Tarea por vencer', description: 'Tus tareas abiertas que vencen hoy o mañana.', permission: null, email: false },
  'calendar.invited': { group: 'tasks', label: 'Invitación a un evento', description: 'Cuando te invitan a un evento del calendario.', permission: null, email: false },
  'finance.due_soon': { group: 'finance', label: 'Cuenta por vencer', description: 'Cuentas por cobrar y por pagar que vencen en los próximos días.', permission: 'finance.read', email: false },
  'finance.overdue': { group: 'finance', label: 'Cuenta vencida', description: 'Cuentas por cobrar y por pagar que ya vencieron.', permission: 'finance.read', email: true },
  'contract.ending': { group: 'contracts', label: 'Contrato por terminar', description: 'Contratos que terminan en los próximos 30 días.', permission: 'contracts.read', email: false },
  'contract.notice': { group: 'contracts', label: 'Fecha de aviso de un contrato', description: 'Cuando se acerca la fecha para avisar si se renueva.', permission: 'contracts.read', email: false },
  'infrastructure.renewal': { group: 'infrastructure', label: 'Renovación de infraestructura', description: 'Servidores, dominios y servicios que renuevan en los próximos 30 días.', permission: 'infrastructure.manage', email: false },
  'license.past_due': { group: 'products', label: 'Licencia con pago vencido', description: 'Una licencia entró en gracia por un cobro vencido.', permission: 'licenses.manage', email: false },
  'license.suspended': { group: 'products', label: 'Licencia suspendida', description: 'Una licencia se suspendió por falta de pago.', permission: 'licenses.manage', email: true },
  'license.recovered': { group: 'products', label: 'Licencia al día', description: 'Una licencia volvió a estar activa al registrarse el pago.', permission: 'licenses.manage', email: false },
  'installation.offline': { group: 'products', label: 'Instalación sin conexión', description: 'Una instalación de producción dejó de reportar.', permission: 'products.manage', email: true },
  'installation.recovered': { group: 'products', label: 'Instalación reconectada', description: 'Una instalación que estaba sin conexión volvió a reportar.', permission: 'products.manage', email: false },
  'monitoring.site_down': { group: 'monitoring', label: 'Sitio caído', description: 'Un sitio monitoreado no responde o responde con error.', permission: 'infrastructure.manage', email: true },
  'monitoring.site_recovered': { group: 'monitoring', label: 'Sitio recuperado', description: 'Un sitio caído volvió a responder.', permission: 'infrastructure.manage', email: false },
  'monitoring.server_silent': { group: 'monitoring', label: 'Servidor sin reportar', description: 'El agente de un servidor dejó de enviar métricas.', permission: 'infrastructure.manage', email: true },
  'monitoring.server_recovered': { group: 'monitoring', label: 'Servidor reportando de nuevo', description: 'El agente de un servidor volvió a enviar métricas.', permission: 'infrastructure.manage', email: false },
  'monitoring.threshold': { group: 'monitoring', label: 'Umbral superado', description: 'CPU, memoria o disco de un servidor por encima de su umbral durante 15 minutos.', permission: 'infrastructure.manage', email: true },
  'monitoring.ssl_expiring': { group: 'monitoring', label: 'Certificado por vencer', description: 'El certificado HTTPS de un dominio vence en 14 días o menos.', permission: 'infrastructure.manage', email: true },
});

/** Canales por defecto de un tipo (un tipo desconocido: solo la bandeja). */
function defaultChannels(type) {
  const entry = NOTIFICATION_TYPES[type];
  return { inApp: true, email: entry ? entry.email : false };
}

/**
 * A qué pantalla del frontend lleva el vínculo de un aviso (para el enlace del
 * correo). Mismo mapa que el frontend (notification-labels.js).
 */
function linkPath(linkType, linkId) {
  switch (linkType) {
    case 'task':
      return `/tasks/${linkId}`;
    case 'calendar_event':
      return `/calendar?event=${linkId}`;
    case 'receivable':
      return `/finance/receivables/${linkId}`;
    case 'payable':
      return `/finance/payables/${linkId}`;
    case 'payment':
      return `/finance/payments/${linkId}`;
    case 'contract':
      return `/contracts/${linkId}`;
    case 'project':
      return `/projects/${linkId}`;
    case 'server':
      return `/infrastructure/servers/${linkId}`;
    case 'domain':
      return '/infrastructure/domains';
    case 'service':
      return '/infrastructure/services';
    case 'document':
      return `/documents/${linkId}`;
    case 'license':
      return `/products/licenses/${linkId}`;
    case 'product_installation':
      return `/products/installations/${linkId}`;
    case 'monitored_site':
      return `/infrastructure/monitoring/sites/${linkId}`;
    default:
      return null;
  }
}

/** Pantalla de preferencias (el pie de cada correo lleva aquí). */
const PREFERENCES_PATH = '/notifications/preferences';

module.exports = { CHANNELS, NOTIFICATION_GROUPS, NOTIFICATION_TYPES, defaultChannels, linkPath, PREFERENCES_PATH };
