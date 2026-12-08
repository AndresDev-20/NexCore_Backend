'use strict';

/**
 * Servicios recurrentes (Fase 17, tarea 17.2).
 *
 * Reglas:
 * - Pertenecen a un contrato de la empresa que no esté terminado ni cancelado.
 *   Empiezan en o después del inicio del contrato.
 * - Importe por período: subtotal + IVA (total > 0), moneda activa, categoría
 *   de INGRESO activa. Periodicidad mensual, trimestral, semestral o anual.
 * - Los períodos se cuentan desde el inicio del servicio; `nextBillingDate` es
 *   el inicio del próximo período por cobrar (NULL si ya pasó el fin).
 * - Mientras no se haya cobrado ningún período, cambian libremente inicio,
 *   moneda y periodicidad; después, solo importes futuros, nombre, categoría,
 *   fin y notas (409). Terminado: solo notas.
 * - Estados: active ↔ paused (con fecha). Al reanudar, los períodos que
 *   empezaron durante la pausa no se cobran. ended: final, con fecha.
 * - Terminar o cancelar el contrato termina sus servicios abiertos (ver
 *   contract.service). Nada se borra; todo queda en auditoría.
 */
const { Op } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, Category, Client, Contract, RecurringService } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { addDays, addMonths } = require('../utils/dates');
const { addDecimal, compareDecimal, divideDecimal, multiplyDecimal } = require('../utils/decimal');
const { FINAL_CONTRACT_STATUSES, SERVICE_CYCLE_MONTHS } = require('../constants/contracts');
const currencyService = require('./currency.service');
const exchangeRateService = require('./exchange-rate.service');
const audit = require('./audit.service');
const { computeTotals, today, invalid } = require('./finance-document.helpers');

const FIELDS = [
  'contractId', 'name', 'description', 'categoryId', 'subtotal', 'taxAmount', 'currencyCode', 'billingCycle', 'startDate', 'endDate',
  'nextPeriodIndex', 'nextBillingDate', 'status', 'pausedOn', 'endedOn', 'notes',
];
const EDITABLE = ['name', 'description', 'categoryId', 'subtotal', 'taxAmount', 'currencyCode', 'billingCycle', 'startDate', 'endDate', 'notes'];
/** Solo mientras no se haya cobrado ningún período. */
const BEFORE_BILLING_ONLY = ['currencyCode', 'billingCycle', 'startDate'];
const NOT_FOUND = 'Servicio recurrente no encontrado';

/* ------------------------------ períodos ------------------------------ */

/** Inicio del período `index` (0 = el primero). */
const periodStart = (service, index) => addMonths(service.startDate, index * SERVICE_CYCLE_MONTHS[service.billingCycle]);

/** Período `index`: { start, end } (el último termina en la fecha de fin del servicio). */
function period(service, index) {
  const start = periodStart(service, index);
  const naturalEnd = addDays(periodStart(service, index + 1), -1);
  return { start, end: service.endDate && service.endDate < naturalEnd ? service.endDate : naturalEnd };
}

/** Inicio del próximo período por cobrar, o null si ya pasó el fin. */
function nextBillingDateOf(service, index = service.nextPeriodIndex) {
  const start = periodStart(service, index);
  return service.endDate && start > service.endDate ? null : start;
}

/** Importe mensual equivalente (sin IVA), para MRR. */
const monthlyAmount = (service) => divideDecimal(service.subtotal, String(SERVICE_CYCLE_MONTHS[service.billingCycle]), { bScale: 0, resultScale: 2 });

/* ---------------------------------------------------------------------- */

const contractAttributes = ['id', 'code', 'title', 'status', 'clientId', 'projectId', 'startDate', 'endDate'];
const include = [
  {
    model: Contract,
    as: 'contract',
    attributes: contractAttributes,
    include: [{ model: Client, as: 'client', attributes: ['id', 'name'] }],
  },
  { model: Category, as: 'category', attributes: ['id', 'name'] },
];

function serialize(service) {
  const contract = service.contract;
  return {
    id: service.id,
    contract: contract
      ? { id: contract.id, code: contract.code, title: contract.title, status: contract.status, client: contract.client ? { id: contract.client.id, name: contract.client.name } : null }
      : null,
    name: service.name,
    description: service.description,
    category: service.category ? { id: service.category.id, name: service.category.name } : null,
    subtotal: service.subtotal,
    taxAmount: service.taxAmount,
    total: addDecimal(service.subtotal, service.taxAmount),
    currencyCode: service.currencyCode,
    billingCycle: service.billingCycle,
    monthlyAmount: monthlyAmount(service),
    startDate: service.startDate,
    endDate: service.endDate,
    status: service.status,
    pausedOn: service.pausedOn,
    endedOn: service.endedOn,
    nextPeriodIndex: service.nextPeriodIndex,
    nextBillingDate: service.nextBillingDate,
    nextPeriod: service.nextBillingDate ? period(service, service.nextPeriodIndex) : null,
    notes: service.notes,
    createdAt: service.createdAt,
    updatedAt: service.updatedAt,
  };
}

const snapshot = (service) => Object.fromEntries(FIELDS.map((f) => [f, service[f] ?? null]));

async function loadContract(companyId, contractId, transaction, { lock = false } = {}) {
  const contract = await findInCompany(Contract, companyId, contractId, {
    transaction,
    notFoundMessage: 'Contrato no encontrado',
    ...(lock ? { lock: transaction.LOCK.UPDATE } : {}),
  });
  return contract;
}

function assertContractOpen(contract) {
  if (FINAL_CONTRACT_STATUSES.includes(contract.status)) {
    throw AppError.conflict('El contrato está terminado o cancelado: sus servicios ya no cambian (solo sus notas)');
  }
}

async function assertRules(companyId, values, changed, contract, transaction) {
  if (changed.has('categoryId')) {
    const category = await Category.findOne({ where: tenantWhere(companyId, { id: values.categoryId }), transaction });
    if (!category) throw invalid('categoryId', 'La categoría no existe en la empresa');
    if (category.type !== 'income') throw invalid('categoryId', 'Debe ser una categoría de ingreso');
    if (!category.isActive) throw invalid('categoryId', 'La categoría está inactiva');
  }
  if (changed.has('currencyCode')) await currencyService.assertActiveCurrency(companyId, values.currencyCode, transaction);
  if (changed.has('startDate') && contract.startDate && values.startDate < contract.startDate) {
    throw invalid('startDate', `El servicio no puede empezar antes que el contrato (${contract.startDate})`);
  }
  if (values.endDate && values.endDate < values.startDate) throw invalid('endDate', 'El fin no puede ser anterior al inicio');
}

/**
 * Ejecuta `work` en la transacción recibida (p. ej. la de activar una licencia,
 * Fase 23) o, si no hay, en una nueva.
 */
const inTransaction = (outer, work) => (outer ? work(outer) : sequelize.transaction(work));

const lock = (companyId, id, transaction) => findInCompany(RecurringService, companyId, id, { lock: transaction.LOCK.UPDATE, transaction, notFoundMessage: NOT_FOUND });

async function reload(service, transaction) {
  await service.reload({ include, transaction });
  return serialize(service);
}

/* ---------------------------------------------------------------------- */

/**
 * Listado. Por defecto activos y pausados; `status` filtra uno,
 * `includeEnded` incluye los terminados. Filtros: contractId, clientId, currencyCode.
 */
async function list(companyId, filters) {
  const { page, limit, offset } = getPagination(filters);
  const where = tenantWhere(companyId);
  if (filters.status) where.status = filters.status;
  else if (!filters.includeEnded) where.status = ['active', 'paused'];
  if (filters.contractId) where.contractId = filters.contractId;
  if (filters.currencyCode) where.currencyCode = filters.currencyCode;
  const contractWhere = filters.clientId ? { clientId: filters.clientId } : undefined;

  const { rows, count } = await RecurringService.findAndCountAll({
    where,
    include: [{ ...include[0], where: contractWhere, required: Boolean(contractWhere) }, include[1]],
    order: [['nextBillingDate', 'ASC'], ['name', 'ASC']],
    limit,
    offset,
    distinct: true,
  });
  return { rows: rows.map(serialize), meta: buildPaginationMeta({ total: count, page, limit }) };
}

async function getById(companyId, id) {
  return serialize(await findInCompany(RecurringService, companyId, id, { include, notFoundMessage: NOT_FOUND }));
}

async function create(companyId, contractId, data, actor, { transaction: outer } = {}) {
  return inTransaction(outer, async (transaction) => {
    const contract = await loadContract(companyId, contractId, transaction, { lock: true });
    assertContractOpen(contract);
    const startDate = data.startDate ?? contract.startDate;
    if (!startDate) throw invalid('startDate', 'Indica desde cuándo se cobra el servicio');

    const values = {
      contractId: contract.id,
      name: data.name,
      description: data.description ?? null,
      categoryId: data.categoryId,
      ...computeTotals(data),
      currencyCode: data.currencyCode ?? contract.currencyCode ?? (await currencyService.getBaseCurrency(companyId, transaction)).baseCurrency,
      billingCycle: data.billingCycle,
      startDate,
      endDate: data.endDate ?? null,
      notes: data.notes ?? null,
    };
    delete values.total;
    await assertRules(companyId, values, new Set(Object.keys(values)), contract, transaction);
    values.nextPeriodIndex = 0;
    values.nextBillingDate = nextBillingDateOf(values, 0);

    const service = await RecurringService.create({ companyId, ...values, status: 'active' }, { transaction });
    await audit.record(
      { ...actor, action: 'recurring_service.created', entityType: 'recurring_service', entityId: service.id, newValues: snapshot(service) },
      transaction
    );
    return reload(service, transaction);
  });
}

async function update(companyId, id, data, actor, { transaction: outer } = {}) {
  return inTransaction(outer, async (transaction) => {
    const service = await lock(companyId, id, transaction);
    const contract = await loadContract(companyId, service.contractId, transaction);
    const before = snapshot(service);
    const contractClosed = FINAL_CONTRACT_STATUSES.includes(contract.status);
    const allowed = service.status === 'ended' || contractClosed ? ['notes'] : EDITABLE;

    const requested = Object.fromEntries(EDITABLE.filter((f) => data[f] !== undefined).map((f) => [f, data[f] ?? null]));
    const blocked = Object.keys(requested).find((f) => !allowed.includes(f));
    if (blocked) {
      throw AppError.conflict('El servicio está terminado (o su contrato cerrado): solo se pueden cambiar sus notas', [{ field: blocked, message: 'No editable' }]);
    }
    if ('subtotal' in requested || 'taxAmount' in requested) {
      const totals = computeTotals({ subtotal: requested.subtotal ?? before.subtotal, taxAmount: requested.taxAmount ?? before.taxAmount });
      requested.subtotal = totals.subtotal;
      requested.taxAmount = totals.taxAmount;
    }
    const changes = Object.fromEntries(
      Object.entries(requested).filter(([f, value]) =>
        ['subtotal', 'taxAmount'].includes(f) ? compareDecimal(value, before[f]) !== 0 : value !== before[f]
      )
    );
    if ('startDate' in changes && !changes.startDate) throw invalid('startDate', 'El servicio necesita fecha de inicio');
    const billed = before.nextPeriodIndex > 0;
    const locked = BEFORE_BILLING_ONLY.find((f) => f in changes && billed);
    if (locked) {
      throw AppError.conflict('Ya se cobraron períodos de este servicio: su inicio, moneda y periodicidad no cambian. Termínalo y crea otro.', [
        { field: locked, message: 'Ya tiene cobros' },
      ]);
    }

    const merged = { ...before, ...changes };
    await assertRules(companyId, merged, new Set(Object.keys(changes)), contract, transaction);
    if (['startDate', 'billingCycle', 'endDate'].some((f) => f in changes) && merged.status !== 'ended') {
      const next = nextBillingDateOf(merged);
      if (next !== before.nextBillingDate) changes.nextBillingDate = next;
    }

    const diff = audit.diffValues(before, { ...merged, ...changes }, Object.keys(changes));
    if (diff) {
      await service.update(changes, { transaction });
      await audit.record({ ...actor, action: 'recurring_service.updated', entityType: 'recurring_service', entityId: service.id, ...diff }, transaction);
    }
    return reload(service, transaction);
  });
}

/**
 * Cambia el estado de un servicio dentro de una transacción (lo reutiliza el
 * contrato al terminar o cancelar). data: { status, date }
 */
async function changeStatusIn(companyId, service, { status, date }, actor, transaction) {
  const before = snapshot(service);
  const changes = { status };
  if (status === 'paused') changes.pausedOn = date;
  if (status === 'active') {
    // Reanudar: los períodos que empezaron durante la pausa no se cobran.
    changes.pausedOn = null;
    let index = service.nextPeriodIndex;
    let next = nextBillingDateOf(service, index);
    while (next && next < date) {
      index += 1;
      next = nextBillingDateOf(service, index);
    }
    changes.nextPeriodIndex = index;
    changes.nextBillingDate = next;
  }
  if (status === 'ended') {
    changes.endedOn = date;
    changes.pausedOn = null;
    changes.nextBillingDate = null;
  }
  await service.update(changes, { transaction });
  await audit.record(
    {
      ...actor,
      action: `recurring_service.${status === 'active' ? 'resumed' : status}`,
      entityType: 'recurring_service',
      entityId: service.id,
      ...audit.diffValues(before, { ...before, ...changes }, Object.keys(changes)),
    },
    transaction
  );
}

/** Pausar (active → paused), reanudar (paused → active) o terminar (→ ended). data: { status, date? } */
async function changeStatus(companyId, id, data, actor, { transaction: outer } = {}) {
  return inTransaction(outer, async (transaction) => {
    const service = await lock(companyId, id, transaction);
    const contract = await loadContract(companyId, service.contractId, transaction);
    assertContractOpen(contract);
    const allowed = { active: ['paused', 'ended'], paused: ['active', 'ended'], ended: [] }[service.status];
    if (service.status === data.status) throw AppError.conflict('El servicio ya está en ese estado');
    if (!allowed.includes(data.status)) throw AppError.conflict('El servicio está terminado: un servicio nuevo se registra aparte');

    const date = data.date ?? (await today(companyId, transaction));
    if (data.status === 'ended' && date < service.startDate && service.nextPeriodIndex > 0) {
      throw invalid('date', 'La fecha de terminación no puede ser anterior al inicio');
    }
    await changeStatusIn(companyId, service, { status: data.status, date }, actor, transaction);
    return reload(service, transaction);
  });
}

/** Termina los servicios abiertos de un contrato (al terminarlo o cancelarlo). */
async function endAllForContract(companyId, contractId, date, actor, transaction) {
  const services = await RecurringService.findAll({
    where: tenantWhere(companyId, { contractId, status: { [Op.ne]: 'ended' } }),
    lock: transaction.LOCK.UPDATE,
    transaction,
  });
  for (const service of services) await changeStatusIn(companyId, service, { status: 'ended', date }, actor, transaction);
  return services.length;
}

/* -------------------------------- MRR / ARR -------------------------------- */

/**
 * Ingresos recurrentes de hoy: servicios activos, de contratos activos, ya
 * iniciados y no vencidos. MRR = suma de los importes mensuales equivalentes
 * (sin IVA); ARR = MRR × 12. Por moneda y en total en moneda base con la
 * última tasa registrada (se informa su fecha). Una moneda sin tasa no se
 * suma al total y se informa en `missingRates`.
 */
async function recurringRevenue(companyId) {
  const day = await today(companyId);
  const { baseCurrency } = await currencyService.getBaseCurrency(companyId);
  const services = await RecurringService.findAll({
    where: tenantWhere(companyId, { status: 'active', startDate: { [Op.lte]: day }, [Op.or]: [{ endDate: null }, { endDate: { [Op.gte]: day } }] }),
    include: [{ model: Contract, as: 'contract', attributes: ['id', 'status'], where: { status: 'active' }, required: true }],
  });

  const byCurrency = new Map();
  for (const service of services) {
    const row = byCurrency.get(service.currencyCode) ?? { currencyCode: service.currencyCode, services: 0, contracts: new Set(), mrr: '0.00' };
    row.services += 1;
    row.contracts.add(service.contractId);
    row.mrr = addDecimal(row.mrr, monthlyAmount(service));
    byCurrency.set(service.currencyCode, row);
  }

  const rows = [];
  const missingRates = [];
  let totalMrr = '0.00';
  for (const row of [...byCurrency.values()].sort((a, b) => a.currencyCode.localeCompare(b.currencyCode))) {
    const item = { currencyCode: row.currencyCode, services: row.services, contracts: row.contracts.size, mrr: row.mrr, arr: multiplyDecimal(row.mrr, '12') };
    try {
      const rate = await exchangeRateService.getEffectiveRate(companyId, row.currencyCode, day);
      item.rate = rate.rate;
      item.rateDate = rate.effectiveDate;
      item.mrrBase = rate.isBase ? row.mrr : multiplyDecimal(row.mrr, rate.rate);
      totalMrr = addDecimal(totalMrr, item.mrrBase);
    } catch (error) {
      if (error.code !== 'RATE_NOT_FOUND') throw error;
      item.rate = null;
      item.rateDate = null;
      item.mrrBase = null;
      missingRates.push(row.currencyCode);
    }
    rows.push(item);
  }

  return {
    date: day,
    baseCurrency,
    byCurrency: rows,
    total: { mrr: totalMrr, arr: multiplyDecimal(totalMrr, '12') },
    missingRates,
  };
}

module.exports = { list, getById, create, update, changeStatus, endAllForContract, recurringRevenue, period, nextBillingDateOf, monthlyAmount };
