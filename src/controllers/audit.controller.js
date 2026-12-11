'use strict';

const auditService = require('../services/audit.service');
const AppError = require('../utils/AppError');
const { sendPaginated, sendSuccess } = require('../utils/response');

/**
 * Quién puede ver el historial de un registro sin audit.read (29.1): quien
 * puede leer ese módulo. Los tipos cuya visibilidad depende de la persona
 * (tareas, documentos, proyectos sin projects.read_all) quedan solo con
 * audit.read, para que el historial no muestre registros que no puede abrir.
 */
const HISTORY_READ_PERMISSIONS = {
  client: 'clients.read',
  client_contact: 'clients.read',
  client_activity: 'clients.read',
  opportunity: 'clients.read',
  project: 'projects.read_all',
  employee: 'team.read',
  vendor: 'finance.read',
  financial_account: 'finance.read',
  receivable: 'finance.read',
  payable: 'finance.read',
  payment: 'finance.read',
  account_transfer: 'finance.read',
  owner_withdrawal: 'finance.personal',
  project_sale: 'projects.financial',
  coffee_lot: 'coffee.read',
  coffee_investment: 'coffee.read',
  coffee_care_plan: 'coffee.read',
  coffee_picker: 'coffee.read',
  coffee_picking_price: 'coffee.read',
  coffee_weighing: 'coffee.read',
  coffee_payroll: 'coffee.read',
  coffee_dry_batch: 'coffee.read',
  coffee_sale: 'coffee.read',
  contract: 'contracts.read',
  recurring_service: 'contracts.read',
  server: 'infrastructure.read',
  domain: 'infrastructure.read',
  infrastructure_service: 'infrastructure.read',
  monitored_site: 'infrastructure.read',
  product: 'products.read',
  product_plan: 'products.read',
  product_installation: 'products.read',
  license: 'licenses.read',
};

/** GET /audit-logs */
async function list(req, res) {
  const access = req.auth.access;
  const canSee = (permission) => access.isSuperadmin || access.permissionSet.has(permission);
  const { rows, meta } = await auditService.list(req.auth.companyId, req.validated, { canSee });
  return sendPaginated(res, rows, meta);
}

/** GET /audit-logs/history/:entityType/:entityId */
async function history(req, res) {
  const access = req.auth.access;
  const canSee = (permission) => Boolean(access.isSuperadmin || access.permissionSet.has(permission));
  const { entityType, entityId } = req.validated;
  const modulePermission = HISTORY_READ_PERMISSIONS[entityType];
  if (!canSee('audit.read') && !(modulePermission && canSee(modulePermission))) throw AppError.forbidden();
  return sendSuccess(res, await auditService.history(req.auth.companyId, entityType, entityId, { canSee }));
}

module.exports = { list, history, HISTORY_READ_PERMISSIONS };
