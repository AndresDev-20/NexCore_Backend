'use strict';

/**
 * Listas mínimas para los formularios de un módulo (Fase 10, tarea 10.3).
 *
 * Existen para no dar permisos de Configuración o de Usuarios a quien solo
 * necesita elegir una moneda o un responsable: devuelven lo indispensable
 * (códigos de moneda activos; id y nombre de usuarios activos), nunca correos,
 * roles ni datos de seguridad.
 */
const {
  Category, Client, Company, CompanySetting, Currency, CompanyCurrency, Domain, Employee, FinancialAccount, Opportunity, PaymentMethod, Project, ProjectMember, Server, User,
  Vendor,
} = require('../api/models');
const { Op } = require('sequelize');
const { tenantWhere } = require('../utils/tenant');
const { resolveScope, applyScope } = require('./project-access.service');

/** Monedas activas (la base primero) y usuarios activos de la empresa, por nombre. */
async function crmLookups(companyId) {
  const company = await Company.findByPk(companyId, { attributes: ['baseCurrency'] });

  const [currencyRows, users] = await Promise.all([
    CompanyCurrency.findAll({
      where: { companyId, isActive: true },
      include: [{ model: Currency, as: 'currency', attributes: ['code', 'name'] }],
    }),
    User.findAll({
      where: tenantWhere(companyId, { status: 'active' }),
      attributes: ['id', 'fullName'],
      order: [['fullName', 'ASC']],
    }),
  ]);

  const currencies = currencyRows
    .map((row) => ({ code: row.currency.code, name: row.currency.name }))
    .sort((a, b) => (a.code === company.baseCurrency ? -1 : b.code === company.baseCurrency ? 1 : a.code.localeCompare(b.code)));

  return {
    baseCurrency: company.baseCurrency,
    currencies,
    users: users.map((user) => ({ id: user.id, fullName: user.fullName })),
  };
}

/**
 * Listas para los formularios de Proyectos: colaboradores activos, clientes
 * no archivados, oportunidades ganadas (con su cliente) y monedas activas.
 * Solo id y nombre: nada de costos, documentos ni datos de contacto.
 */
async function projectLookups(companyId) {
  const [{ baseCurrency, currencies }, employees, clients, opportunities] = await Promise.all([
    crmLookups(companyId),
    Employee.findAll({
      where: tenantWhere(companyId, { status: 'active' }),
      attributes: ['id', 'fullName', 'position'],
      order: [['fullName', 'ASC']],
    }),
    Client.findAll({
      where: tenantWhere(companyId, { archivedAt: null }),
      attributes: ['id', 'name', 'tradeName', 'status'],
      order: [['name', 'ASC']],
    }),
    Opportunity.findAll({
      where: tenantWhere(companyId, { stage: 'won' }),
      attributes: ['id', 'title', 'clientId', 'closedAt'],
      order: [['closedAt', 'DESC']],
      limit: 200,
    }),
  ]);

  return {
    baseCurrency,
    currencies,
    employees: employees.map((e) => ({ id: e.id, fullName: e.fullName, position: e.position })),
    clients: clients.map((c) => ({ id: c.id, name: c.name, tradeName: c.tradeName, status: c.status })),
    wonOpportunities: opportunities.map((o) => ({ id: o.id, title: o.title, clientId: o.clientId, closedAt: o.closedAt })),
  };
}

/** Servidores (id, nombre, estado y fecha de cancelación): nunca IP, recursos ni precios. */
const serverRows = (companyId) =>
  Server.findAll({ where: tenantWhere(companyId), attributes: ['id', 'name', 'status', 'cancelledOn'], order: [['name', 'ASC']] });
const server = (row) => ({ id: row.id, name: row.name, status: row.status, cancelledOn: row.cancelledOn });
const party = (row) => ({ id: row.id, name: row.name, tradeName: row.tradeName, isArchived: Boolean(row.archivedAt) });
/** Proyecto con los clientes que lo compraron (Fase 32: `clientIds`, ventas vigentes; antes era un solo `clientId`). */
const project = (p) => ({ id: p.id, code: p.code, name: p.name, clientIds: p.clientIds ?? [], isArchived: Boolean(p.archivedAt) });

/** Proyectos (where) con `clientIds` de sus compradores. */
async function projectsWithBuyers(companyId, where) {
  const rows = await Project.findAll({ where, attributes: ['id', 'code', 'name', 'archivedAt'], order: [['code', 'DESC']] });
  const buyers = await require('./project-buyers.service').buyersByProject(companyId, rows.map((r) => r.id));
  return rows.map((r) => Object.assign(r, { clientIds: (buyers.get(r.id) ?? []).map((c) => c.id) }));
}

/**
 * Listas para los formularios de Finanzas (Fase 14, tarea 14.1): clientes y
 * proveedores (con su marca de archivado: un tercero archivado puede seguir
 * pagando lo pendiente, pero no recibe documentos nuevos), proyectos, categorías
 * activas de ingreso y gasto, métodos de pago y cuentas activas, monedas activas
 * y el plazo de pago por defecto. Desde la tarea 16.1 también los servidores
 * (solo id, nombre y estado) para imputarles cuentas por pagar. Solo lo
 * indispensable para elegir.
 */
async function financeLookups(companyId, { canSeePersonal = false } = {}) {
  const [{ baseCurrency, currencies }, settings, clients, vendors, projects, categories, paymentMethods, accounts, servers] = await Promise.all([
    crmLookups(companyId),
    CompanySetting.findOne({ where: { companyId }, attributes: ['defaultPaymentTermsDays'] }),
    Client.findAll({ where: tenantWhere(companyId), attributes: ['id', 'name', 'tradeName', 'archivedAt'], order: [['name', 'ASC']] }),
    Vendor.findAll({ where: tenantWhere(companyId), attributes: ['id', 'name', 'tradeName', 'defaultCategoryId', 'archivedAt'], order: [['name', 'ASC']] }),
    projectsWithBuyers(companyId, tenantWhere(companyId)),
    Category.findAll({ where: tenantWhere(companyId, { isActive: true }), attributes: ['id', 'name', 'type', 'parentId'], order: [['name', 'ASC']] }),
    PaymentMethod.findAll({ where: tenantWhere(companyId, { isActive: true }), attributes: ['id', 'name', 'type'], order: [['sortOrder', 'ASC'], ['name', 'ASC']] }),
    FinancialAccount.findAll({ where: tenantWhere(companyId, { isActive: true }), attributes: ['id', 'name', 'type', 'currencyCode', 'openingDate'], order: [['name', 'ASC']] }),
    serverRows(companyId),
  ]);

  const category = (row) => ({ id: row.id, name: row.name, parentId: row.parentId });

  return {
    baseCurrency,
    currencies,
    defaultPaymentTermsDays: settings?.defaultPaymentTermsDays ?? 30,
    clients: clients.map(party),
    vendors: vendors.map((v) => ({ ...party(v), defaultCategoryId: v.defaultCategoryId })),
    projects: projects.map(project),
    incomeCategories: categories.filter((c) => c.type === 'income').map(category),
    expenseCategories: categories.filter((c) => c.type === 'expense').map(category),
    // Categorías de gastos personales (Fase 31): solo con finance.personal.
    ...(canSeePersonal ? { personalCategories: categories.filter((c) => c.type === 'personal').map(category) } : {}),
    paymentMethods: paymentMethods.map((m) => ({ id: m.id, name: m.name, type: m.type })),
    accounts: accounts.map((a) => ({ id: a.id, name: a.name, type: a.type, currencyCode: a.currencyCode, openingDate: a.openingDate })),
    servers: servers.map(server),
  };
}

/**
 * Listas para los formularios de Infraestructura (Fase 16, tarea 16.1): quien
 * gestiona servidores puede no tener permiso de Finanzas ni de Clientes, así
 * que recibe aquí proveedores, clientes y proyectos (con su marca de
 * archivado), servidores, dominios y monedas activas. Solo id, nombre y estado.
 */
async function infrastructureLookups(companyId) {
  const [{ baseCurrency, currencies }, vendors, clients, projects, servers, domains] = await Promise.all([
    crmLookups(companyId),
    Vendor.findAll({ where: tenantWhere(companyId), attributes: ['id', 'name', 'tradeName', 'archivedAt'], order: [['name', 'ASC']] }),
    Client.findAll({ where: tenantWhere(companyId), attributes: ['id', 'name', 'tradeName', 'archivedAt'], order: [['name', 'ASC']] }),
    projectsWithBuyers(companyId, tenantWhere(companyId)),
    serverRows(companyId),
    Domain.findAll({ where: tenantWhere(companyId), attributes: ['id', 'name', 'status'], order: [['name', 'ASC']] }),
  ]);
  return {
    baseCurrency,
    currencies,
    vendors: vendors.map(party),
    clients: clients.map(party),
    projects: projects.map(project),
    servers: servers.map(server),
    domains: domains.map((d) => ({ id: d.id, name: d.name, status: d.status })),
  };
}

/**
 * Listas para los formularios de Contratos (Fase 17, tarea 17.4): clientes y
 * proyectos (con su marca de archivado y sus compradores), usuarios
 * activos (responsables), categorías activas de ingreso y monedas activas.
 * Quien gestiona contratos (Comercial) no necesita permisos de Finanzas.
 */
async function contractLookups(companyId) {
  const [{ baseCurrency, currencies, users }, clients, projects, categories] = await Promise.all([
    crmLookups(companyId),
    Client.findAll({ where: tenantWhere(companyId), attributes: ['id', 'name', 'tradeName', 'archivedAt'], order: [['name', 'ASC']] }),
    projectsWithBuyers(companyId, tenantWhere(companyId)),
    Category.findAll({ where: tenantWhere(companyId, { isActive: true, type: 'income' }), attributes: ['id', 'name', 'parentId'], order: [['name', 'ASC']] }),
  ]);
  return {
    baseCurrency,
    currencies,
    users,
    clients: clients.map(party),
    projects: projects.map(project),
    incomeCategories: categories.map((c) => ({ id: c.id, name: c.name, parentId: c.parentId })),
  };
}

/**
 * Listas para los formularios de Tareas y Horas (Fase 19, tarea 19.4): los
 * proyectos no archivados que el actor ve, cada uno con su equipo (responsable
 * y miembros activos, colaboradores activos: los elegibles como responsable de
 * una tarea o para registrar horas) y `canLogForOthers` (si el actor registra
 * horas de otros en ese proyecto). `myEmployeeId`: el colaborador del usuario
 * (null si no tiene). Solo id y nombre: nunca costos.
 */
async function taskLookups(companyId, actor) {
  const scope = await resolveScope(companyId, actor);
  const [projects, me] = await Promise.all([
    Project.findAll({
      where: applyScope(tenantWhere(companyId, { archivedAt: null }), companyId, scope),
      attributes: ['id', 'code', 'name', 'managerEmployeeId'],
      order: [['code', 'DESC']],
    }),
    Employee.findOne({ where: tenantWhere(companyId, { userId: actor.userId, status: 'active' }), attributes: ['id'] }),
  ]);
  const ids = projects.map((p) => p.id);
  const members = ids.length
    ? await ProjectMember.findAll({ where: { companyId, projectId: ids, leftAt: null }, attributes: ['projectId', 'employeeId'] })
    : [];
  const employeeIds = [...new Set([...members.map((m) => m.employeeId), ...projects.map((p) => p.managerEmployeeId).filter(Boolean)])];
  const employees = employeeIds.length
    ? await Employee.findAll({ where: tenantWhere(companyId, { id: { [Op.in]: employeeIds }, status: 'active' }), attributes: ['id', 'fullName'], order: [['fullName', 'ASC']] })
    : [];
  const byId = new Map(employees.map((e) => [e.id, { id: e.id, fullName: e.fullName }]));
  const myEmployeeId = me?.id ?? null;

  return {
    myEmployeeId,
    projects: projects.map((p) => {
      const team = new Set([p.managerEmployeeId, ...members.filter((m) => m.projectId === p.id).map((m) => m.employeeId)]);
      return {
        id: p.id,
        code: p.code,
        name: p.name,
        managerEmployeeId: p.managerEmployeeId,
        team: employees.filter((e) => team.has(e.id)).map((e) => byId.get(e.id)),
        canLogForOthers: Boolean(actor.canManageProjects || (myEmployeeId && p.managerEmployeeId === myEmployeeId)),
      };
    }),
  };
}

/**
 * Listas para el formulario de Documentos (21.5): categorías, tipos y tamaño
 * permitidos, y a qué se puede vincular según los permisos del usuario:
 * clientes (clients.read), proyectos visibles no archivados y contratos no
 * cancelados (contracts.read). Las tareas y los movimientos financieros se
 * vinculan desde su propia pantalla.
 */
async function documentLookups(companyId, actor) {
  const { DOCUMENT_CATEGORIES, ALLOWED_FILE_TYPES } = require('../constants/documents');
  const config = require('../config/env');
  const scope = await resolveScope(companyId, actor);
  const [clients, projects, contracts] = await Promise.all([
    actor.can.clients ? Client.findAll({ where: tenantWhere(companyId, { archivedAt: null }), attributes: ['id', 'name'], order: [['name', 'ASC']] }) : [],
    projectsWithBuyers(companyId, applyScope(tenantWhere(companyId, { archivedAt: null }), companyId, scope)),
    actor.can.contracts
      ? require('../api/models').Contract.findAll({ where: tenantWhere(companyId, { status: { [Op.ne]: 'cancelled' } }), attributes: ['id', 'code', 'title', 'clientId', 'projectId'], order: [['code', 'DESC']] })
      : [],
  ]);
  return {
    categories: DOCUMENT_CATEGORIES,
    allowedExtensions: Object.keys(ALLOWED_FILE_TYPES),
    maxUploadMb: Math.round(config.storage.maxUploadBytes / (1024 * 1024)),
    clients: clients.map((c) => ({ id: c.id, name: c.name })),
    projects: projects.map((p) => ({ id: p.id, code: p.code, name: p.name, clientIds: p.clientIds })),
    contracts: contracts.map((c) => ({ id: c.id, code: c.code, title: c.title, clientId: c.clientId, projectId: c.projectId })),
  };
}

/**
 * Licencias (23.5): lo que necesita el formulario de activar una licencia.
 * - products: activos, con sus planes del manifiesto vigente, días de prueba
 *   y precios activos de esos planes;
 * - installations: activas, con sus tenants (cliente y si ya tienen licencia vigente);
 * - clients: no archivados · contracts: abiertos (para usar uno existente).
 */
async function licenseLookups(companyId) {
  const models = require('../api/models');
  const { addDecimal } = require('../utils/decimal');
  const { PLAN_CODES } = require('../constants/products');
  const products = await models.Product.findAll({
    where: tenantWhere(companyId, { status: 'active' }),
    include: [{ model: models.ProductManifest, as: 'currentManifest', attributes: ['content', 'trialDays'] }],
    order: [['name', 'ASC']],
  });
  const productIds = products.map((p) => p.id);
  const [prices, installations, tenants, open, clients, contracts] = await Promise.all([
    models.ProductPlan.findAll({ where: { companyId, productId: productIds, isActive: true }, order: [['planCode', 'ASC'], ['billingCycle', 'ASC'], ['currencyCode', 'ASC']] }),
    models.ProductInstallation.findAll({ where: { companyId, productId: productIds, status: 'active' }, attributes: ['id', 'name', 'productId', 'tenancy', 'environment'], order: [['name', 'ASC']] }),
    models.ProductTenant.findAll({
      where: { companyId },
      attributes: ['id', 'installationId', 'tenantRef', 'clientId'],
      include: [{ model: Client, as: 'client', attributes: ['name'] }],
      order: [['tenantRef', 'ASC']],
    }),
    models.License.findAll({ where: { companyId, status: { [Op.ne]: 'cancelled' } }, attributes: ['tenantId'] }),
    Client.findAll({ where: tenantWhere(companyId, { archivedAt: null }), attributes: ['id', 'name'], order: [['name', 'ASC']] }),
    models.Contract.findAll({ where: tenantWhere(companyId, { status: ['draft', 'active', 'suspended'] }), attributes: ['id', 'code', 'title', 'clientId'], order: [['code', 'DESC']] }),
  ]);
  const licensed = new Set(open.map((l) => l.tenantId));
  return {
    products: products.map((p) => {
      const manifest = p.currentManifest?.content;
      const plans = manifest ? PLAN_CODES.filter((c) => manifest.plans[c]).map((code) => ({ code, name: manifest.plans[code].name })) : [];
      return {
        id: p.id,
        code: p.code,
        name: p.name,
        trialDays: p.currentManifest?.trialDays ?? null,
        plans,
        prices: prices
          .filter((x) => x.productId === p.id && plans.some((plan) => plan.code === x.planCode))
          .map((x) => ({ id: x.id, planCode: x.planCode, billingCycle: x.billingCycle, currencyCode: x.currencyCode, total: addDecimal(x.subtotal, x.taxAmount) })),
      };
    }),
    installations: installations.map((i) => ({
      id: i.id,
      name: i.name,
      productId: i.productId,
      tenancy: i.tenancy,
      environment: i.environment,
      tenants: tenants
        .filter((t) => t.installationId === i.id)
        .map((t) => ({ id: t.id, tenantRef: t.tenantRef, clientId: t.clientId, clientName: t.client?.name ?? null, hasOpenLicense: licensed.has(t.id) })),
    })),
    clients: clients.map((c) => ({ id: c.id, name: c.name })),
    contracts: contracts.map((c) => ({ id: c.id, code: c.code, title: c.title, clientId: c.clientId })),
  };
}

/**
 * Listas para los filtros de los reportes (Fase 28, tarea 28.1). Quien ve
 * reportes puede no tener permiso de Finanzas, Proyectos o Equipo, así que
 * recibe aquí solo lo que ya puede consultar en los reportes:
 * - clientes, proveedores y categorías (incluidos archivados e inactivos, para
 *   filtrar el historial), solo con reports.financial;
 * - proyectos, con el alcance del usuario (todos con projects.read_all);
 * - colaboradores, solo con team.read;
 * - usuarios (para el reporte de auditoría), solo con audit.read.
 * Una lista que el usuario no puede ver no viene en la respuesta.
 * actor: { can(permiso), canSeeAll, userId }
 */
async function reportLookups(companyId, actor) {
  const financial = actor.can('reports.financial');
  const scope = await resolveScope(companyId, { canSeeAll: actor.canSeeAll, userId: actor.userId });
  const [projects, clients, vendors, categories, employees] = await Promise.all([
    projectsWithBuyers(companyId, applyScope(tenantWhere(companyId), companyId, scope)),
    financial ? Client.findAll({ where: tenantWhere(companyId), attributes: ['id', 'name', 'tradeName', 'archivedAt'], order: [['name', 'ASC']] }) : null,
    financial ? Vendor.findAll({ where: tenantWhere(companyId), attributes: ['id', 'name', 'tradeName', 'archivedAt'], order: [['name', 'ASC']] }) : null,
    financial ? Category.findAll({ where: tenantWhere(companyId), attributes: ['id', 'name', 'type', 'parentId', 'isActive'], order: [['name', 'ASC']] }) : null,
    actor.can('team.read') ? Employee.findAll({ where: tenantWhere(companyId), attributes: ['id', 'fullName', 'status'], order: [['fullName', 'ASC']] }) : null,
  ]);

  const result = { projects: projects.map(project) };
  if (financial) {
    const category = (row) => ({ id: row.id, name: row.name, parentId: row.parentId, isActive: row.isActive });
    Object.assign(result, {
      clients: clients.map(party),
      vendors: vendors.map(party),
      incomeCategories: categories.filter((c) => c.type === 'income').map(category),
      expenseCategories: categories.filter((c) => c.type === 'expense').map(category),
    });
    // Reporte de gastos personales (Fase 31): sus categorías y las cuentas, solo con finance.personal.
    if (actor.can('finance.personal')) {
      const accounts = await FinancialAccount.findAll({ where: tenantWhere(companyId), attributes: ['id', 'name', 'currencyCode', 'isActive'], order: [['name', 'ASC']] });
      Object.assign(result, {
        personalCategories: categories.filter((c) => c.type === 'personal').map(category),
        accounts: accounts.map((a) => ({ id: a.id, name: a.name, currencyCode: a.currencyCode, isActive: a.isActive })),
      });
    }
  }
  if (employees) result.employees = employees.map((e) => ({ id: e.id, fullName: e.fullName, isActive: e.status === 'active' }));
  // Auditoría (29.1): los usuarios, para filtrar el reporte por quién hizo la acción.
  if (actor.can('audit.read')) {
    const users = await User.findAll({ where: tenantWhere(companyId), attributes: ['id', 'fullName', 'status'], order: [['fullName', 'ASC']], paranoid: false });
    result.users = users.map((u) => ({ id: u.id, fullName: u.fullName, isActive: u.status === 'active' }));
  }
  return result;
}

module.exports = { crmLookups, projectLookups, financeLookups, infrastructureLookups, contractLookups, taskLookups, documentLookups, licenseLookups, reportLookups };
