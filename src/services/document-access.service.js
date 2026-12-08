'use strict';

/**
 * Vínculos y visibilidad de los documentos (Fase 21, tarea 21.2).
 *
 * Un documento se ve si el usuario tiene documents.read y además puede ver
 * TODO lo que tiene vinculado:
 * - cliente → clients.read · contrato → contracts.read · tarea → tasks.read
 * - cuenta por cobrar, por pagar o pago → finance.read
 * - proyecto → que el proyecto le sea visible (projects.read_all, o ser su
 *   responsable o miembro activo).
 * Sin vínculos, el documento es general y lo ve quien tiene documents.read.
 *
 * Al vincular se completan los vínculos implícitos (la tarea aporta su
 * proyecto; el contrato y la cuenta por cobrar, su cliente y su proyecto; la
 * cuenta por pagar, su proyecto; el pago, su cliente). Si se envía uno que no
 * coincide, 422. Así el documento aparece también en la ficha del cliente o
 * del proyecto, y al eliminar una tarea su adjunto conserva el proyecto.
 */
const { Op, literal } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, Client, Contract, Document, Payable, Payment, Project, Receivable, Task } = require('../api/models');
const { tenantWhere } = require('../utils/tenant');
const { hasPermission } = require('../middlewares/authorize');
const { accessFromRequest, resolveScope, findVisibleProject } = require('./project-access.service');

/** Vínculo → modelo, permiso que exige, atributos que se muestran y vínculos que aporta. */
const LINKS = {
  clientId: { model: Client, as: 'client', permission: 'clients', attributes: ['id', 'name'] },
  projectId: { model: Project, as: 'project', permission: null, attributes: ['id', 'code', 'name'] },
  contractId: { model: Contract, as: 'contract', permission: 'contracts', attributes: ['id', 'code', 'title', 'clientId', 'projectId'], implies: ['clientId', 'projectId'] },
  receivableId: { model: Receivable, as: 'receivable', permission: 'finance', attributes: ['id', 'code', 'status', 'clientId', 'projectId'], implies: ['clientId', 'projectId'] },
  payableId: { model: Payable, as: 'payable', permission: 'finance', attributes: ['id', 'code', 'status', 'projectId'], implies: ['projectId'] },
  paymentId: { model: Payment, as: 'payment', permission: 'finance', attributes: ['id', 'code', 'status', 'clientId'], implies: ['clientId'] },
  taskId: { model: Task, as: 'task', permission: 'tasks', attributes: ['id', 'title', 'projectId'], implies: ['projectId'] },
};
const LINK_FIELDS = Object.keys(LINKS);
const FINANCIAL_LINKS = ['receivableId', 'payableId', 'paymentId'];
const LABELS = { clientId: 'el cliente', projectId: 'el proyecto', contractId: 'el contrato', receivableId: 'la cuenta por cobrar', payableId: 'la cuenta por pagar', paymentId: 'el pago', taskId: 'la tarea' };

/** Actor de documentos: alcance de proyectos y qué módulos puede ver. */
async function documentActor(req) {
  const [clients, contracts, finance, tasks] = await Promise.all(
    ['clients.read', 'contracts.read', 'finance.read', 'tasks.read'].map((key) => hasPermission(req, key))
  );
  return { ...accessFromRequest(req), can: { clients, contracts, finance, tasks } };
}

/** Condiciones de visibilidad para un `where` de Document (se combinan con Op.and). */
async function visibilityConditions(companyId, actor, transaction) {
  const conditions = [];
  if (!actor.can.clients) conditions.push({ clientId: null });
  if (!actor.can.contracts) conditions.push({ contractId: null });
  if (!actor.can.tasks) conditions.push({ taskId: null });
  if (!actor.can.finance) conditions.push({ receivableId: null, payableId: null, paymentId: null });
  const scope = await resolveScope(companyId, actor, transaction);
  if (scope) {
    if (!scope.employeeId) conditions.push({ projectId: null });
    else {
      const visible = literal(
        `(SELECT p.id FROM projects p WHERE p.company_id = ${sequelize.escape(companyId)} AND (p.manager_employee_id = ${sequelize.escape(scope.employeeId)} ` +
          `OR p.id IN (SELECT pm.project_id FROM project_members pm WHERE pm.company_id = ${sequelize.escape(companyId)} AND pm.employee_id = ${sequelize.escape(scope.employeeId)} AND pm.left_at IS NULL)))`
      );
      conditions.push({ [Op.or]: [{ projectId: null }, { projectId: { [Op.in]: visible } }] });
    }
  }
  return conditions;
}

/** Documento visible para el actor (otra empresa o sin acceso → 404), opcionalmente bloqueado. */
async function findVisibleDocument(companyId, id, actor, { transaction, lock } = {}) {
  const doc = await Document.findOne({
    where: tenantWhere(companyId, { id, [Op.and]: await visibilityConditions(companyId, actor, transaction) }),
    transaction,
    ...(lock ? { lock: transaction.LOCK.UPDATE } : {}),
  });
  if (!doc) throw AppError.notFound('Documento no encontrado');
  return doc;
}

const invalidLink = (field, message) => AppError.validation([{ field, location: 'body', message }]);

/** Carga y valida un registro a vincular: debe existir en la empresa y ser visible para el actor. */
async function loadTarget(companyId, field, id, actor, transaction) {
  const link = LINKS[field];
  const hidden = () => invalidLink(field, `${LABELS[field][0].toUpperCase()}${LABELS[field].slice(1)} no existe o no tienes acceso`);
  if (link.permission && !actor.can[link.permission]) throw hidden();
  if (field === 'projectId') {
    try {
      return await findVisibleProject(companyId, id, actor, { transaction, attributes: link.attributes });
    } catch (error) {
      if (error.statusCode === 404) throw hidden();
      throw error;
    }
  }
  const row = await link.model.findOne({ where: tenantWhere(companyId, { id }), attributes: link.attributes, transaction });
  if (!row) throw hidden();
  return row;
}

/**
 * Vínculos resultantes de `data` sobre los actuales (`current`, al editar):
 * valida cada uno nuevo, completa los implícitos y rechaza contradicciones.
 * Devuelve el objeto con los 7 campos (null si no hay vínculo).
 */
async function resolveLinks(companyId, data, actor, transaction, current = {}) {
  const links = Object.fromEntries(LINK_FIELDS.map((f) => [f, data[f] !== undefined ? data[f] : (current[f] ?? null)]));
  const explicit = new Set(LINK_FIELDS.filter((f) => data[f] !== undefined && data[f] !== null));

  // Los que aportan otros vínculos primero (contrato, cuentas, pago, tarea).
  const order = [...LINK_FIELDS].sort((a, b) => (LINKS[b].implies?.length ?? 0) - (LINKS[a].implies?.length ?? 0));
  for (const field of order) {
    if (!links[field] || (links[field] === current[field] && !explicit.has(field))) continue;
    const target = await loadTarget(companyId, field, links[field], actor, transaction);
    for (const implied of LINKS[field].implies ?? []) {
      const value = target[implied];
      if (!value) continue;
      if (links[implied] && links[implied] !== value) {
        throw invalidLink(implied, `No coincide con ${LABELS[field]} (que pertenece a otro ${implied === 'clientId' ? 'cliente' : 'proyecto'})`);
      }
      links[implied] = value;
    }
  }
  // Los implícitos que se agregaron también deben ser visibles.
  for (const field of LINK_FIELDS) {
    if (links[field] && links[field] !== current[field] && !explicit.has(field)) await loadTarget(companyId, field, links[field], actor, transaction);
  }
  return links;
}

/** ¿El documento está vinculado a un movimiento financiero ya confirmado (no borrador)? */
async function confirmedFinancialLink(doc, transaction) {
  for (const field of FINANCIAL_LINKS) {
    if (!doc[field]) continue;
    const row = await LINKS[field].model.findByPk(doc[field], { attributes: ['id', 'status'], transaction });
    if (row && row.status !== 'draft') return field;
  }
  return null;
}

/**
 * Para los borradores financieros: no se eliminan si tienen documentos
 * vinculados (se desvinculan o se vinculan a otro antes).
 */
async function assertNoDocuments(field, id, transaction) {
  const count = await Document.count({ where: { [field]: id }, transaction });
  if (count > 0) {
    throw AppError.conflict(`Tiene ${count === 1 ? 'un documento vinculado' : `${count} documentos vinculados`}: desvincúlalo${count === 1 ? '' : 's'} antes de eliminar el borrador`);
  }
}

/** Includes para mostrar los vínculos. */
const linkIncludes = () => Object.values(LINKS).map((l) => ({ model: l.model, as: l.as, attributes: l.attributes.filter((a) => !a.endsWith('Id') || a === 'id'), required: false }));

/** Vínculos para la respuesta. */
function serializeLinks(doc) {
  const pick = (row, attrs) => (row ? Object.fromEntries(attrs.map((a) => [a, row[a]])) : null);
  return {
    client: pick(doc.client, ['id', 'name']),
    project: pick(doc.project, ['id', 'code', 'name']),
    contract: pick(doc.contract, ['id', 'code', 'title']),
    receivable: pick(doc.receivable, ['id', 'code', 'status']),
    payable: pick(doc.payable, ['id', 'code', 'status']),
    payment: pick(doc.payment, ['id', 'code', 'status']),
    task: pick(doc.task, ['id', 'title']),
  };
}

module.exports = {
  LINK_FIELDS,
  FINANCIAL_LINKS,
  documentActor,
  visibilityConditions,
  findVisibleDocument,
  resolveLinks,
  confirmedFinancialLink,
  assertNoDocuments,
  linkIncludes,
  serializeLinks,
};
