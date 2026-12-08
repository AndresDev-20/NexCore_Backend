'use strict';

/**
 * Cobros recurrentes (Fase 17, tarea 17.3): convierte los períodos vencidos de
 * los servicios recurrentes en cuentas por cobrar en BORRADOR.
 *
 * Reglas:
 * - Se cobran los servicios activos de contratos activos cuyo próximo período
 *   empieza en o antes de `until` (hoy por defecto; máximo 31 días adelante,
 *   para facturar por anticipado).
 * - Cada período se cobra al empezar: emisión = inicio del período, concepto
 *   con el nombre del servicio y el período, cliente y proyecto del contrato,
 *   categoría, moneda e importes del servicio; vencimiento según el plazo de
 *   Preferencias. Nunca se registran pagos.
 * - Idempotente: cada servicio se procesa en su propia transacción con el
 *   servicio bloqueado, avanza su próximo período y el índice único
 *   (servicio, inicio del período) impide cobrar dos veces lo mismo aunque dos
 *   generaciones corran a la vez. Repetirla no duplica nada.
 * - Máximo 24 períodos por servicio en una corrida (si quedan más, se informa).
 * - Un servicio que no se puede cobrar (cliente archivado, categoría o moneda
 *   inactiva) se informa y no detiene a los demás.
 */
const { Op, UniqueConstraintError } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, Category, Client, Contract, RecurringService } = require('../api/models');
const { tenantWhere } = require('../utils/tenant');
const { addDays, formatDateOnly: formatDate } = require('../utils/dates');
const { addDecimal } = require('../utils/decimal');
const receivableService = require('./receivable.service');
const { period, nextBillingDateOf } = require('./recurring-service.service');
const audit = require('./audit.service');
const { today } = require('./finance-document.helpers');

const MAX_PERIODS_PER_SERVICE = 24;
const MAX_ADVANCE_DAYS = 31;


/** "Mantenimiento mensual — 1 nov 2026 a 30 nov 2026" (máximo 200 caracteres). */
function conceptOf(service, { start, end }) {
  const suffix = ` — ${formatDate(start)} a ${formatDate(end)}`;
  return `${service.name.slice(0, 200 - suffix.length)}${suffix}`;
}

const candidateInclude = [
  {
    model: Contract,
    as: 'contract',
    attributes: ['id', 'code', 'title', 'status', 'clientId', 'projectId'],
    where: { status: 'active' },
    required: true,
    include: [{ model: Client, as: 'client', attributes: ['id', 'name', 'archivedAt'] }],
  },
  { model: Category, as: 'category', attributes: ['id', 'name', 'isActive'] },
];

async function resolveUntil(companyId, until) {
  const day = await today(companyId);
  const limit = addDays(day, MAX_ADVANCE_DAYS);
  const target = until ?? day;
  if (target > limit) {
    throw AppError.validation([{ field: 'until', location: 'body', message: `Se puede generar hasta ${MAX_ADVANCE_DAYS} días adelante (${limit})` }]);
  }
  return target;
}

/** Períodos por cobrar de un servicio hasta `until` (sin escribir nada). */
function pendingPeriods(service, until) {
  const periods = [];
  let index = service.nextPeriodIndex;
  let start = nextBillingDateOf(service, index);
  while (start && start <= until && periods.length < MAX_PERIODS_PER_SERVICE) {
    periods.push({ index, ...period(service, index) });
    index += 1;
    start = nextBillingDateOf(service, index);
  }
  const more = Boolean(start && start <= until);
  return { periods, nextIndex: index, nextBillingDate: start, more };
}

/** Motivo por el que un servicio no se puede cobrar ahora, o null. */
function blockReason(service) {
  if (service.contract.client?.archivedAt) return 'El cliente del contrato está archivado';
  if (!service.category?.isActive) return 'La categoría de ingreso del servicio está inactiva';
  return null;
}

const candidates = (companyId, until, transaction) =>
  RecurringService.findAll({
    where: tenantWhere(companyId, { status: 'active', nextBillingDate: { [Op.lte]: until } }),
    include: candidateInclude,
    order: [['nextBillingDate', 'ASC'], ['name', 'ASC']],
    transaction,
  });

const serviceBrief = (service) => ({
  id: service.id,
  name: service.name,
  contract: { id: service.contract.id, code: service.contract.code, title: service.contract.title },
  client: service.contract.client ? { id: service.contract.client.id, name: service.contract.client.name } : null,
});

/**
 * Qué se generaría hasta `until`: por servicio, sus períodos con el importe, y
 * los totales por moneda. No escribe nada.
 */
async function preview(companyId, { until } = {}) {
  const target = await resolveUntil(companyId, until);
  const services = await candidates(companyId, target);
  const items = [];
  const skipped = [];
  const totals = new Map();
  for (const service of services) {
    const reason = blockReason(service);
    if (reason) {
      skipped.push({ service: serviceBrief(service), reason });
      continue;
    }
    const { periods, more } = pendingPeriods(service, target);
    const total = addDecimal(service.subtotal, service.taxAmount);
    for (const p of periods) {
      items.push({
        service: serviceBrief(service),
        periodStart: p.start,
        periodEnd: p.end,
        concept: conceptOf(service, p),
        currencyCode: service.currencyCode,
        subtotal: service.subtotal,
        taxAmount: service.taxAmount,
        total,
      });
      const row = totals.get(service.currencyCode) ?? { currencyCode: service.currencyCode, charges: 0, total: '0.00' };
      row.charges += 1;
      row.total = addDecimal(row.total, total);
      totals.set(service.currencyCode, row);
    }
    if (more) skipped.push({ service: serviceBrief(service), reason: `Tiene más de ${MAX_PERIODS_PER_SERVICE} períodos pendientes: se generan en varias corridas` });
  }
  return {
    until: target,
    charges: items,
    totalsByCurrency: [...totals.values()].sort((a, b) => a.currencyCode.localeCompare(b.currencyCode)),
    skipped,
  };
}

/** Genera los cobros de un servicio en una transacción (servicio bloqueado). */
async function billService(companyId, serviceId, until, actor) {
  return sequelize.transaction(async (transaction) => {
    // Primero se bloquea el servicio (sin JOIN) y luego se cargan su contrato y categoría.
    const service = await RecurringService.findOne({ where: tenantWhere(companyId, { id: serviceId }), lock: transaction.LOCK.UPDATE, transaction });
    // Otra corrida pudo haberlo cobrado o pausado mientras tanto.
    if (!service || service.status !== 'active' || !service.nextBillingDate || service.nextBillingDate > until) return { receivables: [], more: false };
    await service.reload({ include: candidateInclude.map((i) => ({ ...i, required: false, where: undefined })), transaction });
    if (service.contract?.status !== 'active') return { receivables: [], more: false };
    const reason = blockReason(service);
    if (reason) throw AppError.conflict(reason);

    const { periods, nextIndex, nextBillingDate, more } = pendingPeriods(service, until);
    const receivables = [];
    for (const p of periods) {
      const doc = await receivableService.createIn(
        companyId,
        {
          clientId: service.contract.clientId,
          projectId: service.contract.projectId,
          categoryId: service.categoryId,
          concept: conceptOf(service, p),
          issueDate: p.start,
          currencyCode: service.currencyCode,
          subtotal: service.subtotal,
          taxAmount: service.taxAmount,
          notes: `Generado del contrato ${service.contract.code} (${service.name}).`,
          recurringServiceId: service.id,
          periodStart: p.start,
          periodEnd: p.end,
        },
        actor,
        transaction
      );
      receivables.push({ id: doc.id, periodStart: p.start, periodEnd: p.end, total: doc.total, currencyCode: doc.currencyCode });
    }
    const before = { nextPeriodIndex: service.nextPeriodIndex, nextBillingDate: service.nextBillingDate };
    const changes = { nextPeriodIndex: nextIndex, nextBillingDate };
    await service.update(changes, { transaction });
    await audit.record(
      {
        ...actor,
        action: 'recurring_service.billed',
        entityType: 'recurring_service',
        entityId: service.id,
        oldValues: before,
        newValues: { ...changes, periods: periods.map((p) => p.start), receivableIds: receivables.map((r) => r.id) },
      },
      transaction
    );
    return { service: serviceBrief(service), receivables, more };
  });
}

/**
 * Genera, como borrador, los cobros de los períodos que empiezan hasta `until`.
 * Devuelve lo creado y lo que no se pudo cobrar (con el motivo).
 */
async function generate(companyId, { until } = {}, actor) {
  const target = await resolveUntil(companyId, until);
  const services = await candidates(companyId, target);
  const generated = [];
  const skipped = [];
  for (const candidate of services) {
    try {
      const result = await billService(companyId, candidate.id, target, actor);
      for (const r of result.receivables) generated.push({ ...r, service: result.service });
      if (result.more) skipped.push({ service: result.service, reason: `Quedan períodos pendientes: genera otra vez para continuar` });
    } catch (error) {
      const reason = error instanceof UniqueConstraintError ? 'Ese período ya se había generado' : error.message;
      skipped.push({ service: serviceBrief(candidate), reason });
    }
  }
  return { until: target, generated: generated.length, receivables: generated, skipped };
}

module.exports = { preview, generate, MAX_PERIODS_PER_SERVICE };
