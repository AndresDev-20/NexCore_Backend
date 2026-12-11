'use strict';

/**
 * Catálogo de permisos y roles base de NexCore.
 *
 * Es la fuente de verdad: los seeders lo cargan en la base de datos y los
 * middlewares de autorización usarán estas claves. Para agregar permisos en
 * una fase futura se crea un seeder nuevo que inserte solo los nuevos.
 */

const PERMISSIONS = [
  // Dashboard
  { key: 'dashboard.read', module: 'dashboard', description: 'Ver el dashboard operativo' },
  { key: 'dashboard.financial', module: 'dashboard', description: 'Ver indicadores financieros en el dashboard' },

  // Empresa y configuración
  { key: 'company.read', module: 'company', description: 'Ver los datos de la empresa' },
  { key: 'company.update', module: 'company', description: 'Modificar los datos de la empresa' },
  { key: 'settings.read', module: 'settings', description: 'Ver la configuración (monedas, categorías, métodos de pago)' },
  { key: 'settings.manage', module: 'settings', description: 'Modificar la configuración' },

  // Usuarios y roles
  { key: 'users.read', module: 'users', description: 'Ver usuarios' },
  { key: 'users.create', module: 'users', description: 'Crear usuarios' },
  { key: 'users.update', module: 'users', description: 'Editar usuarios, activarlos o desactivarlos' },
  { key: 'roles.read', module: 'roles', description: 'Ver roles y sus permisos' },
  { key: 'roles.manage', module: 'roles', description: 'Crear y modificar roles y asignar permisos' },

  // Clientes y CRM
  { key: 'clients.read', module: 'clients', description: 'Ver clientes, contactos y oportunidades' },
  { key: 'clients.create', module: 'clients', description: 'Crear clientes, contactos y oportunidades' },
  { key: 'clients.update', module: 'clients', description: 'Editar clientes, contactos y oportunidades' },
  { key: 'clients.delete', module: 'clients', description: 'Archivar clientes' },

  // Contratos y servicios recurrentes
  { key: 'contracts.read', module: 'contracts', description: 'Ver contratos y servicios recurrentes' },
  { key: 'contracts.create', module: 'contracts', description: 'Crear contratos y servicios recurrentes' },
  { key: 'contracts.update', module: 'contracts', description: 'Editar contratos y servicios recurrentes' },
  { key: 'contracts.delete', module: 'contracts', description: 'Cancelar o archivar contratos' },

  // Proyectos
  { key: 'projects.read', module: 'projects', description: 'Ver proyectos' },
  // Sin este permiso, solo se ven los proyectos de los que se es responsable o miembro (Fase 11).
  { key: 'projects.read_all', module: 'projects', description: 'Ver todos los proyectos (no solo en los que participa)' },
  { key: 'projects.create', module: 'projects', description: 'Crear proyectos' },
  { key: 'projects.update', module: 'projects', description: 'Editar proyectos, equipo y versiones' },
  { key: 'projects.delete', module: 'projects', description: 'Archivar proyectos' },
  { key: 'projects.financial', module: 'projects', description: 'Ver precios, costos y rentabilidad de proyectos' },
  { key: 'projects.sell', module: 'projects', description: 'Registrar ventas de proyectos (cuotas por cobrar y contrato de mensualidad)' },

  // Tareas y calendario
  { key: 'tasks.read', module: 'tasks', description: 'Ver tareas' },
  { key: 'tasks.create', module: 'tasks', description: 'Crear tareas' },
  { key: 'tasks.update', module: 'tasks', description: 'Editar tareas y registrar tiempo' },
  { key: 'tasks.delete', module: 'tasks', description: 'Eliminar tareas' },
  { key: 'calendar.read', module: 'calendar', description: 'Ver el calendario' },

  // Infraestructura
  { key: 'infrastructure.read', module: 'infrastructure', description: 'Ver servidores, dominios y servicios' },
  { key: 'infrastructure.manage', module: 'infrastructure', description: 'Crear y modificar infraestructura' },
  { key: 'infrastructure.financial', module: 'infrastructure', description: 'Ver costos de infraestructura' },

  // Finanzas
  { key: 'finance.read', module: 'finance', description: 'Ver cuentas por cobrar, por pagar y pagos' },
  { key: 'finance.create', module: 'finance', description: 'Registrar cuentas y pagos' },
  { key: 'finance.update', module: 'finance', description: 'Editar registros financieros en borrador' },
  { key: 'finance.approve', module: 'finance', description: 'Confirmar registros financieros' },
  { key: 'finance.void', module: 'finance', description: 'Anular registros financieros confirmados' },
  // Fase 31: el detalle de los gastos personales del dueño es privado.
  { key: 'finance.personal', module: 'finance', description: 'Ver y registrar gastos personales (retiros del dueño)' },

  // Equipo
  { key: 'team.read', module: 'team', description: 'Ver colaboradores' },
  { key: 'team.manage', module: 'team', description: 'Crear y modificar colaboradores' },
  { key: 'team.costs', module: 'team', description: 'Ver costos por hora de los colaboradores' },

  // Documentos
  { key: 'documents.read', module: 'documents', description: 'Ver y descargar documentos' },
  { key: 'documents.upload', module: 'documents', description: 'Subir documentos' },
  { key: 'documents.delete', module: 'documents', description: 'Eliminar documentos' },

  // Productos y licencias (Fase 23)
  { key: 'products.read', module: 'products', description: 'Ver productos, planes, precios e instalaciones' },
  { key: 'products.manage', module: 'products', description: 'Crear y modificar productos, precios, manifiestos e instalaciones' },
  { key: 'licenses.read', module: 'licenses', description: 'Ver licencias y su historial' },
  { key: 'licenses.manage', module: 'licenses', description: 'Activar, cambiar, suspender, reactivar y cancelar licencias' },

  // Reportes y auditoría
  { key: 'reports.read', module: 'reports', description: 'Ver reportes operativos' },
  { key: 'reports.financial', module: 'reports', description: 'Ver reportes financieros' },
  { key: 'reports.export', module: 'reports', description: 'Exportar reportes a Excel y PDF' },
  { key: 'audit.read', module: 'audit', description: 'Ver el registro de auditoría' },

  // NexCoffe (Fase 34): el cultivo de café del dueño. Ningún rol base lo trae.
  { key: 'coffee.read', module: 'coffee', description: 'Ver NexCoffe: lotes, inversiones, plan de labores y su panel' },
  { key: 'coffee.manage', module: 'coffee', description: 'Crear y modificar lotes y el plan de labores de NexCoffe' },
  { key: 'coffee.invest', module: 'coffee', description: 'Registrar y anular inversiones de NexCoffe (puede usar cuentas de Nexoon)' },
  { key: 'coffee.harvest', module: 'coffee', description: 'Anotar recolectores, pesajes y el precio por kilo de la cosecha de NexCoffe' },
  { key: 'coffee.sell', module: 'coffee', description: 'Registrar el café seco en bodega y las ventas de NexCoffe (puede usar cuentas de Nexoon)' },
];

const ALL_KEYS = PERMISSIONS.map((p) => p.key);
const exclude = (...keys) => ALL_KEYS.filter((key) => !keys.includes(key));

/**
 * Roles base. `permissions: '*'` = todos los permisos del catálogo.
 * El superadministrador además tiene acceso total en el middleware de
 * autorización, para no quedar bloqueado si se agrega un permiso nuevo.
 */
const SYSTEM_ROLES = [
  {
    slug: 'superadmin',
    name: 'Superadministrador',
    description: 'Propietario de la empresa. Control total del sistema.',
    permissions: '*',
  },
  {
    slug: 'admin',
    name: 'Administrador',
    description: 'Administra la operación. No modifica la empresa, los roles ni anula registros financieros.',
    permissions: exclude('company.update', 'roles.manage', 'finance.void', 'finance.personal', 'coffee.read', 'coffee.manage', 'coffee.invest', 'coffee.harvest', 'coffee.sell'),
  },
  {
    slug: 'finance',
    name: 'Finanzas',
    description: 'Gestiona cobros, pagos, flujo de caja y reportes financieros.',
    permissions: [
      'dashboard.read', 'dashboard.financial',
      'company.read', 'settings.read',
      'clients.read', 'contracts.read',
      'projects.read', 'projects.read_all', 'projects.financial', 'projects.sell',
      'infrastructure.read', 'infrastructure.financial',
      'finance.read', 'finance.create', 'finance.update', 'finance.approve',
      'team.read', 'team.costs',
      'documents.read', 'documents.upload',
      'calendar.read',
      'products.read', 'licenses.read',
      'reports.read', 'reports.financial', 'reports.export',
    ],
  },
  {
    slug: 'project_manager',
    name: 'Project Manager',
    description: 'Gestiona proyectos, tareas y equipo de trabajo.',
    permissions: [
      'dashboard.read',
      'clients.read', 'contracts.read',
      'projects.read', 'projects.read_all', 'projects.create', 'projects.update',
      'tasks.read', 'tasks.create', 'tasks.update', 'tasks.delete',
      'calendar.read',
      'infrastructure.read',
      'team.read',
      'documents.read', 'documents.upload',
      'products.read',
      'reports.read',
    ],
  },
  {
    slug: 'developer',
    name: 'Desarrollador',
    description: 'Trabaja en proyectos y tareas asignadas.',
    permissions: [
      'dashboard.read',
      'projects.read',
      'tasks.read', 'tasks.create', 'tasks.update',
      'calendar.read',
      'infrastructure.read',
      'documents.read',
    ],
  },
  {
    slug: 'sales',
    name: 'Comercial',
    description: 'Gestiona clientes, oportunidades y contratos.',
    permissions: [
      'dashboard.read',
      'clients.read', 'clients.create', 'clients.update',
      'contracts.read', 'contracts.create', 'contracts.update',
      'projects.read', 'projects.read_all',
      'calendar.read',
      'documents.read', 'documents.upload',
      'products.read', 'licenses.read', 'licenses.manage',
      'reports.read',
    ],
  },
];

/** Devuelve las claves de permiso de un rol base. */
function resolveRolePermissions(role) {
  return role.permissions === '*' ? [...ALL_KEYS] : [...role.permissions];
}

module.exports = { PERMISSIONS, SYSTEM_ROLES, ALL_KEYS, resolveRolePermissions };
