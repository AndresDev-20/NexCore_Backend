'use strict';

/**
 * Textos de la auditoría para el reporte exportable (Fase 29, tarea 29.1).
 * La pantalla de Auditoría tiene sus propios textos (más detallados, con los
 * valores); aquí basta una frase por acción, sin valores.
 */

/** Eventos de seguridad. */
const SECURITY_ACTIONS = {
  'auth.login_succeeded': 'Inició sesión',
  'auth.login_failed': 'Intento de inicio de sesión fallido',
  'auth.account_locked': 'Cuenta bloqueada por intentos fallidos',
  'auth.login_blocked': 'Intento de inicio de sesión con la cuenta bloqueada',
  'auth.login_denied': 'Inicio de sesión rechazado (usuario o empresa desactivados)',
  'auth.logout': 'Cerró sesión',
  'auth.password_changed': 'Cambió su contraseña',
  'auth.session_reuse_detected': 'Sesión reutilizada: se cerraron todas sus sesiones',
  'user.password_reset': 'Restableció la contraseña de un usuario',
};

/** Tipo de registro → nombre (plural, para agrupar) y nombre con artículo (para la frase). */
const ENTITIES = {
  company: ['Empresa', 'la empresa'],
  company_settings: ['Preferencias', 'las preferencias'],
  currency: ['Monedas', 'una moneda'],
  exchange_rate: ['Tasas de cambio', 'una tasa de cambio'],
  category: ['Categorías', 'una categoría'],
  payment_method: ['Métodos de pago', 'un método de pago'],
  user: ['Usuarios', 'un usuario'],
  role: ['Roles', 'un rol'],
  employee: ['Equipo', 'un colaborador'],
  client: ['Clientes', 'un cliente'],
  client_contact: ['Contactos', 'un contacto'],
  opportunity: ['Oportunidades', 'una oportunidad'],
  client_activity: ['Actividades comerciales', 'una actividad comercial'],
  project: ['Proyectos', 'un proyecto'],
  project_member: ['Equipo de proyectos', 'un miembro de un proyecto'],
  project_milestone: ['Entregas', 'una entrega'],
  project_version: ['Versiones', 'una versión'],
  vendor: ['Proveedores', 'un proveedor'],
  financial_account: ['Cuentas financieras', 'una cuenta financiera'],
  receivable: ['Cuentas por cobrar', 'una cuenta por cobrar'],
  payable: ['Cuentas por pagar', 'una cuenta por pagar'],
  payment: ['Pagos', 'un pago'],
  account_transfer: ['Traslados', 'un traslado entre cuentas'],
  server: ['Servidores', 'un servidor'],
  domain: ['Dominios', 'un dominio'],
  infrastructure_service: ['Servicios de infraestructura', 'un servicio de infraestructura'],
  contract: ['Contratos', 'un contrato'],
  recurring_service: ['Servicios recurrentes', 'un servicio recurrente'],
  task: ['Tareas', 'una tarea'],
  time_entry: ['Horas', 'un registro de horas'],
  document: ['Documentos', 'un documento'],
  calendar_event: ['Calendario', 'un evento del calendario'],
  product: ['Productos', 'un producto'],
  product_plan: ['Precios de productos', 'un precio de plan'],
  product_manifest: ['Manifiestos', 'un manifiesto'],
  product_installation: ['Instalaciones', 'una instalación'],
  license: ['Licencias', 'una licencia'],
  report: ['Reportes', 'un reporte'],
  monitored_site: ['Sitios monitoreados', 'un sitio monitoreado'],
  server_monitor: ['Agentes de monitoreo', 'el agente de monitoreo de un servidor'],
  owner_withdrawal: ['Gastos personales', 'un gasto personal'],
  project_sale: ['Ventas de proyectos', 'una venta de proyecto'],
  coffee_lot: ['NexCoffe: lotes', 'un lote de café'],
  coffee_investment: ['NexCoffe: inversiones', 'una inversión en el café'],
  coffee_care_plan: ['NexCoffe: plan de labores', 'una labor del plan'],
  coffee_picker: ['NexCoffe: recolectores', 'un recolector'],
  coffee_picking_price: ['NexCoffe: precio del kilo', 'el precio del kilo recogido'],
  coffee_weighing: ['NexCoffe: pesajes', 'un pesaje'],
  coffee_payroll: ['NexCoffe: pagos a recolectores', 'una planilla de recolectores'],
  coffee_dry_batch: ['NexCoffe: entradas a bodega', 'una entrada de café seco'],
  coffee_sale: ['NexCoffe: ventas de café', 'una venta de café'],
};

const VERBS = {
  created: 'Creó',
  updated: 'Modificó',
  deleted: 'Eliminó',
  issued: 'Emitió',
  voided: 'Anuló',
  confirmed: 'Confirmó',
  allocated: 'Aplicó',
  archived: 'Archivó',
  unarchived: 'Desarchivó',
  restored: 'Restauró',
  cancelled: 'Canceló',
  activated: 'Activó',
  deactivated: 'Desactivó',
  reactivated: 'Reactivó',
  suspended: 'Suspendió',
  resumed: 'Reanudó',
  paused: 'Pausó',
  ended: 'Finalizó',
  completed: 'Completó',
  reopened: 'Reabrió',
  retired: 'Retiró',
  revoked: 'Revocó',
  moved: 'Movió',
  assigned: 'Asignó',
  subscribed: 'Suscribió',
  received: 'Recibió',
  exported: 'Exportó',
  delivered: 'Marcó como entregada',
  added: 'Agregó',
  removed: 'Retiró',
  enabled: 'Activó',
  disabled: 'Desactivó',
  status_changed: 'Cambió el estado de',
  stage_changed: 'Cambió la etapa de',
  won: 'Ganó',
  lost: 'Marcó como perdida',
  commented: 'Comentó',
  billed: 'Generó el cobro de',
  secret_rotated: 'Rotó el secreto de',
  credentials_rotated: 'Rotó la credencial de',
  plan_changed: 'Cambió el plan de',
  allocation_changed: 'Cambió la distribución de costos de',
  contract_linked: 'Vinculó el contrato de mensualidad a',
  installments_added: 'Programó cuotas de',
};

const entityLabel = (type) => ENTITIES[type]?.[0] ?? type;

/** Frase de una acción: «Emitió una cuenta por cobrar», «Inició sesión». */
function describeAction(action, entityType) {
  if (SECURITY_ACTIONS[action]) return SECURITY_ACTIONS[action];
  if (action.startsWith('license.auto_')) return 'Cambió automáticamente el estado de una licencia';
  const [entity, ...rest] = action.split('.');
  const verb = VERBS[rest.join('.')];
  const noun = ENTITIES[entity]?.[1] ?? ENTITIES[entityType]?.[1];
  return verb && noun ? `${verb} ${noun}` : action;
}

const isSecurityAction = (action) => Boolean(SECURITY_ACTIONS[action]);

module.exports = { SECURITY_ACTIONS, describeAction, entityLabel, isSecurityAction };
