'use strict';

/**
 * Ventas de proyectos (Fase 32, tarea 32.1).
 *
 * Un proyecto tiene su PRECIO DE LISTA fijo y se vende a muchos clientes. Cada
 * venta (VEN-0001):
 * - copia el precio de lista del proyecto ese día (con su moneda) y guarda el
 *   PRECIO ACORDADO con el cliente (descuento si es menor; 0 = regalo);
 * - su plan de pagos son CUENTAS POR COBRAR emitidas al registrar la venta (una
 *   por cuota, con su vencimiento). La suma de las cuotas es exactamente el
 *   precio acordado. No se registran pagos: el cliente paga desde Finanzas;
 * - puede crear en el mismo paso su CONTRATO DE MENSUALIDAD (hosting, nube y
 *   mantenimiento) con un servicio recurrente mensual, anual, cada 2 años…, que
 *   se cobra desde Contratos › Cobros;
 * - en curso → entregada (con la fecha real) · cancelada (con motivo): al
 *   cancelar se anulan las cuotas sin pagos; las pagadas se conservan (ese
 *   dinero entró) y una cuota con abono parcial lo impide.
 * - Programar cuotas después (ventas migradas o reprogramaciones): la suma de
 *   las cuotas vigentes no puede pasar del precio acordado.
 * Todo en una transacción y en auditoría.
 */
const { Op } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, Category, Client, Contract, Opportunity, Project, ProjectSale, Receivable, RecurringService, User } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { addDecimal, compareDecimal, normalizeDecimal, subtractDecimal } = require('../utils/decimal');
const { MAX_INSTALLMENTS, SALE_PREFIX, SALE_SEQUENCE } = require('../constants/projects');
const currencyService = require('./currency.service');
const sequenceService = require('./sequence.service');
const audit = require('./audit.service');
const receivables = require('./receivable.service');
const contracts = require('./contract.service');
const recurringServices = require('./recurring-service.service');
const { today, invalid } = require('./finance-document.helpers');

const NOT_FOUND = 'Venta no encontrada';
const FIELDS = [
  'code', 'projectId', 'clientId', 'opportunityId', 'contractId', 'categoryId', 'saleDate', 'currencyCode', 'listPrice', 'listCurrencyCode',
  'agreedPrice', 'startDate', 'estimatedDeliveryDate', 'actualDeliveryDate', 'status', 'notes', 'cancelReason',
];
const EDITABLE = ['startDate', 'estimatedDeliveryDate', 'notes'];
const SORT_FIELDS = { saleDate: 'saleDate', code: 'code', agreedPrice: 'agreedPrice', createdAt: 'createdAt' };
const userAttributes = ['id', 'fullName'];

const include = [
  { model: Project, as: 'project', attributes: ['id', 'code', 'name', 'archivedAt'] },
  { model: Client, as: 'client', attributes: ['id', 'name', 'archivedAt'] },
  { model: Opportunity, as: 'opportunity', attributes: ['id', 'title', 'stage'] },
  { model: Contract, as: 'contract', attributes: ['id', 'code', 'title', 'status'] },
  { model: Category, as: 'category', attributes: ['id', 'name'] },
  { model: User, as: 'createdBy', attributes: userAttributes, paranoid: false },
  { model: User, as: 'cancelledBy', attributes: userAttributes, paranoid: false },
];

const snapshot = (sale) => Object.fromEntries(FIELDS.map((f) => [f, sale[f] ?? null]));
const isZero = (value) => compareDecimal(value, '0') === 0;
const person = (u) => (u ? { id: u.id, fullName: u.fullName } : null);
const money = (value) => normalizeDecimal(value ?? '0', 2);

/** Descuento frente al precio de lista (solo si están en la misma moneda). */
function discountOf(sale) {
  if (sale.listPrice === null || sale.listPrice === undefined || sale.listCurrencyCode !== sale.currencyCode) return null;
  const amount = subtractDecimal(sale.listPrice, sale.agreedPrice);
  if (compareDecimal(amount, '0') <= 0 || isZero(sale.listPrice)) return { amount: compareDecimal(amount, '0') < 0 ? amount : '0.00', percent: null };
  // Porcentaje con 2 decimales, en enteros (centavos) para no usar flotantes.
  const units = (v) => BigInt(normalizeDecimal(v, 2).replace('.', ''));
  const basis = (units(amount) * 10000n + units(sale.listPrice) / 2n) / units(sale.listPrice);
  const percent = `${basis / 100n}.${String(basis % 100n).padStart(2, '0')}`;
  return { amount, percent };
}

/** Cifras de las cuotas por venta: Map(saleId → { … }). Excluye las anuladas. */
async function figuresOf(companyId, saleIds, day, transaction) {
  if (!saleIds.length) return new Map();
  const [rows] = await sequelize.query(
    `SELECT project_sale_id AS saleId,
            COUNT(*) AS installments,
            SUM(total) AS scheduled,
            SUM(amount_paid) AS paid,
            SUM(CASE WHEN status IN ('issued', 'partially_paid') AND due_date < :day THEN total - amount_paid ELSE 0 END) AS overdue,
            MIN(CASE WHEN status IN ('issued', 'partially_paid') THEN due_date END) AS nextDueDate
       FROM receivables
      WHERE company_id = :companyId AND project_sale_id IN (:saleIds) AND status <> 'void'
      GROUP BY project_sale_id`,
    { replacements: { companyId, saleIds, day }, transaction }
  );
  // Lo cobrado sin IVA, en moneda base (Fase 32, 32.2): lo que cuenta como utilidad.
  const collected = await require('./cash-profit.service').netBy(companyId, 'income', 'project_sale_id', null, { ids: saleIds });
  return new Map(rows.map((r) => [r.saleId, { ...r, collectedBase: collected.get(r.saleId) ?? '0.00' }]));
}

function serialize(sale, figures) {
  const f = figures ?? {};
  const scheduled = money(f.scheduled);
  const paid = money(f.paid);
  return {
    id: sale.id,
    code: sale.code,
    status: sale.status,
    project: sale.project ? { id: sale.project.id, code: sale.project.code, name: sale.project.name, isArchived: Boolean(sale.project.archivedAt) } : null,
    client: sale.client ? { id: sale.client.id, name: sale.client.name, isArchived: Boolean(sale.client.archivedAt) } : null,
    opportunity: sale.opportunity ? { id: sale.opportunity.id, title: sale.opportunity.title } : null,
    contract: sale.contract ? { id: sale.contract.id, code: sale.contract.code, title: sale.contract.title, status: sale.contract.status } : null,
    category: sale.category ? { id: sale.category.id, name: sale.category.name } : null,
    saleDate: sale.saleDate,
    currencyCode: sale.currencyCode,
    listPrice: sale.listPrice,
    listCurrencyCode: sale.listCurrencyCode,
    agreedPrice: sale.agreedPrice,
    isGift: isZero(sale.agreedPrice),
    discount: discountOf(sale),
    startDate: sale.startDate,
    estimatedDeliveryDate: sale.estimatedDeliveryDate,
    actualDeliveryDate: sale.actualDeliveryDate,
    notes: sale.notes,
    // Plan de pagos: lo programado en cuotas vigentes, lo pagado y lo que falta.
    payments: {
      installments: Number(f.installments ?? 0),
      scheduled,
      paid,
      balance: subtractDecimal(scheduled, paid),
      overdue: money(f.overdue),
      unscheduled: subtractDecimal(sale.agreedPrice, scheduled),
      nextDueDate: f.nextDueDate ?? null,
      // Lo cobrado sin IVA en moneda base (la utilidad de la venta, Fase 32).
      collectedBase: f.collectedBase ?? '0.00',
    },
    createdBy: person(sale.createdBy),
    cancelledBy: person(sale.cancelledBy),
    cancelledAt: sale.cancelledAt,
    cancelReason: sale.cancelReason,
    createdAt: sale.createdAt,
  };
}

async function present(sale, transaction) {
  await sale.reload({ include, transaction });
  const day = await today(sale.companyId, transaction);
  const figures = await figuresOf(sale.companyId, [sale.id], day, transaction);
  return serialize(sale, figures.get(sale.id));
}

const lock = (companyId, id, transaction) => findInCompany(ProjectSale, companyId, id, { lock: transaction.LOCK.UPDATE, transaction, notFoundMessage: NOT_FOUND });

/* ------------------------------ validaciones ------------------------------ */

async function loadProject(companyId, projectId, transaction) {
  const project = await Project.findOne({ where: tenantWhere(companyId, { id: projectId }), transaction });
  if (!project) throw invalid('projectId', 'El proyecto no existe en la empresa');
  if (project.archivedAt) throw invalid('projectId', 'El proyecto está archivado');
  return project;
}

async function assertClient(companyId, clientId, transaction) {
  const client = await Client.findOne({ where: tenantWhere(companyId, { id: clientId }), transaction });
  if (!client) throw invalid('clientId', 'El cliente no existe en la empresa');
  if (client.archivedAt) throw invalid('clientId', 'El cliente está archivado');
  return client;
}

async function assertOpportunity(companyId, opportunityId, clientId, transaction) {
  if (!opportunityId) return;
  const opportunity = await Opportunity.findOne({ where: tenantWhere(companyId, { id: opportunityId }), transaction });
  if (!opportunity) throw invalid('opportunityId', 'La oportunidad no existe en la empresa');
  if (opportunity.stage !== 'won') throw invalid('opportunityId', 'Solo se puede vincular una oportunidad ganada');
  if (opportunity.clientId !== clientId) throw invalid('opportunityId', 'La oportunidad no pertenece a ese cliente');
}

function assertDates(values) {
  if (values.startDate && values.estimatedDeliveryDate && values.estimatedDeliveryDate < values.startDate) {
    throw invalid('estimatedDeliveryDate', 'La entrega estimada no puede ser anterior al inicio');
  }
}

/**
 * Cuotas: monto > 0, vencimiento desde la fecha de la venta, a lo sumo
 * MAX_INSTALLMENTS. Devuelve la suma.
 */
function sumInstallments(installments, saleDate, field = 'installments') {
  if (installments.length > MAX_INSTALLMENTS) throw invalid(field, `Máximo ${MAX_INSTALLMENTS} cuotas`);
  let total = '0.00';
  installments.forEach((item, index) => {
    if (compareDecimal(item.amount, '0') <= 0) throw invalid(`${field}[${index}].amount`, 'Cada cuota debe ser mayor que cero');
    if (item.dueDate < saleDate) throw invalid(`${field}[${index}].dueDate`, 'Una cuota no puede vencer antes de la fecha de la venta');
    total = addDecimal(total, item.amount);
  });
  return total;
}

const conceptOf = (project, item, index, count) => {
  if (item.concept) return item.concept;
  const label = count === 1 ? 'pago único' : `cuota ${index + 1} de ${count}`;
  return `${project.name} — ${label}`.slice(0, 200);
};

/** Emite las cuotas como cuentas por cobrar de la venta (en la transacción). */
async function issueInstallments(companyId, sale, project, items, { exchangeRate, offset = 0, total = items.length }, actor, transaction) {
  const ordered = [...items].sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  for (const [index, item] of ordered.entries()) {
    const doc = await receivables.createIn(
      companyId,
      {
        clientId: sale.clientId,
        projectId: sale.projectId,
        projectSaleId: sale.id,
        categoryId: sale.categoryId,
        concept: conceptOf(project, item, offset + index, total),
        issueDate: item.issueDate ?? sale.saleDate,
        dueDate: item.dueDate,
        currencyCode: sale.currencyCode,
        subtotal: normalizeDecimal(item.amount, 2),
        taxAmount: '0',
      },
      actor,
      transaction
    );
    await receivables.issueIn(companyId, doc.id, { exchangeRate }, actor, transaction);
  }
}

/* --------------------------------- lectura --------------------------------- */

/** Listado: projectId, clientId, status, search (código, proyecto o cliente). */
async function list(companyId, filters) {
  const { page, limit, offset } = getPagination(filters);
  const where = tenantWhere(companyId);
  for (const field of ['projectId', 'clientId', 'status']) if (filters[field]) where[field] = filters[field];
  if (filters.search) {
    const term = `%${String(filters.search).replace(/[%_\\]/g, '\\$&')}%`;
    where[Op.or] = [{ code: { [Op.like]: term } }, { '$project.name$': { [Op.like]: term } }, { '$client.name$': { [Op.like]: term } }];
  }
  const sortField = SORT_FIELDS[filters.sort] ?? 'saleDate';
  const order = filters.order === 'asc' ? 'ASC' : 'DESC';
  const { rows, count } = await ProjectSale.findAndCountAll({
    where,
    include,
    order: [[sortField, order], ['code', 'DESC']],
    limit,
    offset,
    distinct: true,
    subQuery: false,
  });
  const figures = await figuresOf(companyId, rows.map((r) => r.id), await today(companyId));
  return { rows: rows.map((r) => serialize(r, figures.get(r.id))), meta: buildPaginationMeta({ total: count, page, limit }) };
}

/** Detalle con sus cuotas (incluidas las anuladas) y el servicio recurrente del contrato. */
async function getById(companyId, id) {
  const sale = await findInCompany(ProjectSale, companyId, id, { include, notFoundMessage: NOT_FOUND });
  const day = await today(companyId);
  const [figures, installments, services] = await Promise.all([
    figuresOf(companyId, [sale.id], day),
    Receivable.findAll({
      where: { companyId, projectSaleId: sale.id },
      attributes: ['id', 'code', 'concept', 'issueDate', 'dueDate', 'currencyCode', 'total', 'amountPaid', 'status'],
      order: [['dueDate', 'ASC'], ['createdAt', 'ASC']],
    }),
    sale.contractId
      ? RecurringService.findAll({
          where: { companyId, contractId: sale.contractId },
          attributes: ['id', 'name', 'subtotal', 'taxAmount', 'currencyCode', 'billingCycle', 'startDate', 'nextBillingDate', 'status'],
          order: [['createdAt', 'ASC']],
        })
      : [],
  ]);
  return {
    ...serialize(sale, figures.get(sale.id)),
    installments: installments.map((r) => ({
      id: r.id,
      code: r.code,
      concept: r.concept,
      issueDate: r.issueDate,
      dueDate: r.dueDate,
      currencyCode: r.currencyCode,
      total: r.total,
      amountPaid: r.amountPaid,
      balance: subtractDecimal(r.total, r.amountPaid),
      status: r.status,
      isOverdue: ['issued', 'partially_paid'].includes(r.status) && r.dueDate < day,
    })),
    recurringServices: services.map((s) => ({
      id: s.id,
      name: s.name,
      subtotal: s.subtotal,
      taxAmount: s.taxAmount,
      currencyCode: s.currencyCode,
      billingCycle: s.billingCycle,
      startDate: s.startDate,
      nextBillingDate: s.nextBillingDate,
      status: s.status,
    })),
  };
}

/* -------------------------------- escritura -------------------------------- */

/**
 * Registrar la venta. data: { projectId, clientId, opportunityId?, saleDate?,
 * currencyCode?, agreedPrice, categoryId?, startDate?, estimatedDeliveryDate?,
 * notes?, exchangeRate?, installments: [{ dueDate, amount, concept? }],
 * recurring?: { contractTitle?, contractType?, name, amount, taxAmount?,
 * billingCycle, startDate, categoryId? } }
 * options: { canCreateContracts } (el controlador valida los permisos).
 */
async function create(companyId, data, actor, { canCreateContracts = false } = {}) {
  if (data.recurring && !canCreateContracts) {
    throw AppError.forbidden('Crear el contrato de mensualidad requiere el permiso de crear contratos');
  }
  return receivables.guarded(() =>
    sequelize.transaction(async (transaction) => {
      const project = await loadProject(companyId, data.projectId, transaction);
      await assertClient(companyId, data.clientId, transaction);
      await assertOpportunity(companyId, data.opportunityId, data.clientId, transaction);

      const saleDate = data.saleDate ?? (await today(companyId, transaction));
      const currencyCode = data.currencyCode ?? project.currencyCode;
      await currencyService.assertActiveCurrency(companyId, currencyCode, transaction);
      const agreedPrice = normalizeDecimal(data.agreedPrice, 2);
      const installments = data.installments ?? [];

      if (isZero(agreedPrice)) {
        if (installments.length) throw invalid('installments', 'Un regalo (precio 0) no tiene cuotas');
      } else {
        if (!installments.length) throw invalid('installments', 'Indica el plan de pagos: al menos una cuota');
        if (!data.categoryId) throw invalid('categoryId', 'Elige la categoría de ingreso de las cuotas');
        const total = sumInstallments(installments, saleDate);
        if (compareDecimal(total, agreedPrice) !== 0) {
          throw invalid('installments', `Las cuotas suman ${total} y el precio acordado es ${agreedPrice}: deben coincidir`);
        }
      }

      const values = {
        projectId: project.id,
        clientId: data.clientId,
        opportunityId: data.opportunityId ?? null,
        categoryId: isZero(agreedPrice) ? null : data.categoryId,
        saleDate,
        currencyCode,
        listPrice: project.developmentPrice ?? null,
        listCurrencyCode: project.developmentPrice === null || project.developmentPrice === undefined ? null : project.currencyCode,
        agreedPrice,
        startDate: data.startDate ?? null,
        estimatedDeliveryDate: data.estimatedDeliveryDate ?? null,
        notes: data.notes ?? null,
      };
      assertDates(values);

      const code = await sequenceService.nextCode(companyId, SALE_SEQUENCE, SALE_PREFIX, transaction);
      const sale = await ProjectSale.create(
        { companyId, code, ...values, status: 'in_progress', createdByUserId: actor.userId ?? null },
        { transaction }
      );
      await audit.record({ ...actor, action: 'project_sale.created', entityType: 'project_sale', entityId: sale.id, newValues: snapshot(sale) }, transaction);

      // Plan de pagos: cuentas por cobrar emitidas (la categoría y el cliente los valida el ciclo de documentos).
      if (installments.length) await issueInstallments(companyId, sale, project, installments, { exchangeRate: data.exchangeRate }, actor, transaction);

      // Contrato de mensualidad (hosting, nube, mantenimiento) con su servicio recurrente.
      if (data.recurring) {
        const r = data.recurring;
        const contract = await contracts.create(
          companyId,
          {
            clientId: sale.clientId,
            projectId: sale.projectId,
            ownerUserId: actor.userId ?? null,
            title: r.contractTitle ?? `${project.name} — hosting y mantenimiento`.slice(0, 200),
            type: r.contractType ?? 'maintenance',
            signedOn: saleDate,
            startDate: r.startDate,
          },
          actor,
          { transaction }
        );
        await contracts.changeStatus(companyId, contract.id, { status: 'active' }, actor, { transaction });
        await recurringServices.create(
          companyId,
          contract.id,
          {
            name: r.name,
            categoryId: r.categoryId ?? data.categoryId,
            subtotal: normalizeDecimal(r.amount, 2),
            taxAmount: r.taxAmount ?? '0',
            currencyCode: r.currencyCode ?? currencyCode,
            billingCycle: r.billingCycle,
            startDate: r.startDate,
          },
          actor,
          { transaction }
        );
        await sale.update({ contractId: contract.id }, { transaction });
        await audit.record(
          { ...actor, action: 'project_sale.contract_linked', entityType: 'project_sale', entityId: sale.id, newValues: { contractId: contract.id, contractCode: contract.code } },
          transaction
        );
      }
      return present(sale, transaction);
    })
  );
}

/** Fechas de trabajo y notas. */
async function update(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const sale = await lock(companyId, id, transaction);
    if (sale.status === 'cancelled') throw AppError.conflict('La venta está cancelada: no se modifica');
    const before = snapshot(sale);
    const changes = Object.fromEntries(EDITABLE.filter((f) => data[f] !== undefined && (data[f] ?? null) !== before[f]).map((f) => [f, data[f] ?? null]));
    assertDates({ ...before, ...changes });
    const diff = audit.diffValues(before, { ...before, ...changes }, Object.keys(changes));
    if (diff) {
      await sale.update(changes, { transaction });
      await audit.record({ ...actor, action: 'project_sale.updated', entityType: 'project_sale', entityId: sale.id, ...diff }, transaction);
    }
    return present(sale, transaction);
  });
}

/** Marcar entregada. data: { actualDeliveryDate? } (hoy por defecto). */
async function deliver(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const sale = await lock(companyId, id, transaction);
    if (sale.status !== 'in_progress') throw AppError.conflict(sale.status === 'delivered' ? 'La venta ya está entregada' : 'La venta está cancelada');
    const day = await today(companyId, transaction);
    const date = data.actualDeliveryDate ?? day;
    if (date > day) throw invalid('actualDeliveryDate', 'La entrega real no puede ser futura');
    if (sale.startDate && date < sale.startDate) throw invalid('actualDeliveryDate', 'La entrega real no puede ser anterior al inicio');
    const before = snapshot(sale);
    const changes = { status: 'delivered', actualDeliveryDate: date };
    await sale.update(changes, { transaction });
    await audit.record(
      { ...actor, action: 'project_sale.delivered', entityType: 'project_sale', entityId: sale.id, ...audit.diffValues(before, { ...before, ...changes }, Object.keys(changes)) },
      transaction
    );
    return present(sale, transaction);
  });
}

/**
 * Programar cuotas (ventas migradas o reprogramadas): la suma de las cuotas
 * vigentes no pasa del precio acordado. data: { installments, exchangeRate?, categoryId? }
 */
async function addInstallments(companyId, id, data, actor) {
  return receivables.guarded(() =>
    sequelize.transaction(async (transaction) => {
      const sale = await lock(companyId, id, transaction);
      if (sale.status === 'cancelled') throw AppError.conflict('La venta está cancelada');
      if (isZero(sale.agreedPrice)) throw AppError.conflict('Es un regalo (precio 0): no tiene cuotas');
      if (!sale.categoryId) {
        if (!data.categoryId) throw invalid('categoryId', 'Elige la categoría de ingreso de las cuotas');
        await sale.update({ categoryId: data.categoryId }, { transaction });
      }
      const project = await Project.findOne({ where: { companyId, id: sale.projectId }, transaction });
      const day = await today(companyId, transaction);
      const current = (await figuresOf(companyId, [sale.id], day, transaction)).get(sale.id);
      const scheduled = money(current?.scheduled);
      const added = sumInstallments(data.installments, sale.saleDate);
      const pending = subtractDecimal(sale.agreedPrice, scheduled);
      if (compareDecimal(added, pending) > 0) {
        throw invalid('installments', `Solo faltan ${pending} por programar y las cuotas nuevas suman ${added}`);
      }
      const count = Number(current?.installments ?? 0);
      // Las cuotas nuevas se emiten hoy (o en la fecha de la venta si es posterior).
      const items = data.installments.map((item) => ({ ...item, issueDate: day < sale.saleDate ? sale.saleDate : day }));
      for (const item of items) if (item.dueDate < item.issueDate) throw invalid('installments', 'Una cuota nueva no puede vencer antes de hoy');
      await issueInstallments(companyId, sale, project, items, { exchangeRate: data.exchangeRate, offset: count, total: count + items.length }, actor, transaction);
      await audit.record(
        { ...actor, action: 'project_sale.installments_added', entityType: 'project_sale', entityId: sale.id, newValues: { count: items.length, amount: added } },
        transaction
      );
      return present(sale, transaction);
    })
  );
}

/**
 * Cancelar con motivo: anula las cuotas sin pagos (exige finance.void si hay
 * alguna) y conserva las pagadas. Una cuota con abono parcial lo impide.
 * El contrato de mensualidad no se toca (se termina desde Contratos).
 * options: { canVoid }
 */
async function cancel(companyId, id, data, actor, { canVoid = false } = {}) {
  return sequelize.transaction(async (transaction) => {
    const sale = await lock(companyId, id, transaction);
    if (sale.status === 'cancelled') throw AppError.conflict('La venta ya está cancelada');
    const open = await Receivable.findAll({ where: { companyId, projectSaleId: sale.id, status: ['issued', 'partially_paid'] }, transaction });
    const partial = open.find((r) => compareDecimal(r.amountPaid, '0') > 0);
    if (partial) {
      throw AppError.conflict(`La cuota ${partial.code} tiene un abono: termina de cobrarla o anula ese pago antes de cancelar la venta`);
    }
    if (open.length && !canVoid) throw AppError.forbidden('Cancelar la venta anula sus cuotas pendientes: requiere el permiso de anular registros financieros');
    for (const doc of open) {
      await receivables.voidIn(companyId, doc.id, { reason: `Venta ${sale.code} cancelada: ${data.reason}`.slice(0, 500) }, actor, transaction);
    }
    const before = snapshot(sale);
    const changes = { status: 'cancelled', cancelReason: data.reason, cancelledAt: new Date(), cancelledByUserId: actor.userId ?? null };
    await sale.update(changes, { transaction });
    await audit.record(
      {
        ...actor,
        action: 'project_sale.cancelled',
        entityType: 'project_sale',
        entityId: sale.id,
        ...audit.diffValues(before, { ...before, ...changes }, ['status', 'cancelReason']),
        newValues: { status: 'cancelled', cancelReason: data.reason, voidedInstallments: open.map((r) => r.code) },
      },
      transaction
    );
    const result = await present(sale, transaction);
    const warnings = [];
    if (sale.contractId) {
      const contract = await Contract.findOne({ where: { companyId, id: sale.contractId }, attributes: ['code', 'status'], transaction });
      if (contract && ['draft', 'active', 'suspended'].includes(contract.status)) {
        warnings.push({ code: 'CONTRACT_OPEN', message: `El contrato ${contract.code} sigue vigente: termínalo en Contratos si ya no se cobra la mensualidad` });
      }
    }
    return { ...result, warnings };
  });
}

module.exports = { list, getById, create, update, deliver, addInstallments, cancel };
