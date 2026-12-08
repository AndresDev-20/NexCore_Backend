'use strict';

/**
 * Estados automáticos de las licencias según los pagos (Fase 23, tarea 23.4).
 * Contrato v1, secciones 7 y 8.
 *
 * Para cada licencia que no esté cancelada ni suspendida a mano:
 * - Prueba con `trialEndsOn` pasado → `suspended` (la prueba terminó).
 * - Paga: busca el cobro VENCIDO más antiguo (cuenta por cobrar emitida o
 *   abonada, no borrador, con vencimiento anterior a hoy) de los servicios
 *   recurrentes de la licencia (incluidos los de planes anteriores):
 *     · ninguno → `active` (si estaba vencida o suspendida por el proceso,
 *       se recupera: «recovered»);
 *     · vencido el día D → gracia hasta D + días de gracia de Preferencias
 *       (10 por defecto): hasta esa fecha `past_due`; después `suspended`.
 * - Una suspensión manual nunca la levanta el proceso. Nada se borra.
 * Cada cambio queda en el historial (sin usuario), en la auditoría, avisa al
 * producto por webhook y a quien tiene `licenses.manage` dentro de NexCore.
 */
const { Op } = require('sequelize');
const { sequelize, CompanySetting, Client, License, Product, Receivable, RecurringService } = require('../api/models');
const { addDays, formatDateOnly } = require('../utils/dates');
const notifications = require('./notification.service');
const audit = require('./audit.service');
const licenses = require('./license.service');
const { today } = require('./finance-document.helpers');

const OVERDUE_STATUSES = ['issued', 'partially_paid'];
const EVENT_OF = { past_due: 'past_due', suspended: 'auto_suspended', active: 'recovered' };

/** El cobro vencido más antiguo de los servicios de la licencia, o null. */
async function oldestOverdue(license, day, transaction) {
  const services = await RecurringService.findAll({ where: { companyId: license.companyId, licenseId: license.id }, attributes: ['id'], transaction });
  const ids = [...new Set([license.recurringServiceId, ...services.map((s) => s.id)].filter(Boolean))];
  if (ids.length === 0) return null;
  return Receivable.findOne({
    where: { companyId: license.companyId, recurringServiceId: ids, status: OVERDUE_STATUSES, dueDate: { [Op.lt]: day } },
    attributes: ['id', 'code', 'dueDate'],
    order: [['dueDate', 'ASC']],
    transaction,
  });
}

/**
 * Estado que corresponde hoy. Devuelve { status, graceUntil, reason, receivable } o null si no aplica.
 */
async function targetOf(license, day, graceDays, transaction) {
  if (license.status === 'cancelled') return null;
  if (license.status === 'suspended' && license.statusSource === 'manual') return null;

  if (!license.recurringServiceId) {
    if (license.status === 'trial' && license.trialEndsOn < day) {
      return { status: 'suspended', graceUntil: null, reason: `La prueba terminó el ${formatDateOnly(license.trialEndsOn)}` };
    }
    return null;
  }

  const receivable = await oldestOverdue(license, day, transaction);
  if (!receivable) return { status: 'active', graceUntil: null, reason: null };
  const graceUntil = addDays(receivable.dueDate, graceDays);
  if (day <= graceUntil) return { status: 'past_due', graceUntil, reason: null, receivable };
  return { status: 'suspended', graceUntil: null, reason: `Pago vencido: ${receivable.code} (vencía el ${formatDateOnly(receivable.dueDate)}; gracia hasta el ${formatDateOnly(graceUntil)})`, receivable };
}

async function notifyTeam(license, to, transaction) {
  const [product, client] = await Promise.all([
    Product.findByPk(license.productId, { attributes: ['name'], transaction }),
    Client.findByPk(license.clientId, { attributes: ['name'], transaction }),
  ]);
  const users = await notifications.usersWithPermission(license.companyId, 'licenses.manage', { transaction });
  const label = `${product.name} · ${client.name}`;
  const texts = {
    past_due: () => [`Licencia con pago vencido: ${label}`, `Tiene un cobro vencido: sigue funcionando hasta el ${formatDateOnly(license.graceUntil)} y, si no se paga, se suspende al día siguiente.`],
    suspended: () => [`Licencia suspendida: ${label}`, license.suspendedReason],
    active: () => [`Licencia al día: ${label}`, 'Se registró el pago: la licencia volvió a estar activa.'],
  }[to]();
  await notifications.notify(
    license.companyId,
    users,
    {
      type: `license.${to === 'active' ? 'recovered' : to}`,
      title: texts[0].slice(0, 200),
      body: texts[1]?.slice(0, 500) ?? null,
      linkType: 'license',
      linkId: license.id,
      dedupeKey: `license:${license.id}:${to}:${license.updatedAt.toISOString()}`.slice(0, 150),
    },
    { transaction }
  );
}

/**
 * Revisa una licencia y aplica el cambio que corresponda (en su propia
 * transacción, con la licencia bloqueada). Devuelve el estado nuevo o null.
 */
async function evaluate(licenseId, { day, graceDays }) {
  return sequelize.transaction(async (transaction) => {
    const license = await License.findByPk(licenseId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!license) return null;
    const target = await targetOf(license, day, graceDays, transaction);
    if (!target) return null;
    const statusChanges = target.status !== license.status;
    const graceChanges = (target.graceUntil ?? null) !== (license.graceUntil ?? null);
    if (!statusChanges && !graceChanges) return null;

    const before = licenses.snapshot(license);
    await license.update(
      {
        status: target.status,
        graceUntil: target.graceUntil,
        suspendedReason: target.status === 'suspended' ? target.reason : null,
        ...(statusChanges ? { statusSource: 'auto' } : {}),
      },
      { transaction }
    );
    const actor = { companyId: license.companyId, userId: null };
    if (statusChanges) {
      await licenses.recordEvent(
        license,
        EVENT_OF[target.status],
        { fromStatus: before.status, fromPlan: before.planCode, reason: target.reason, details: target.receivable ? { receivableId: target.receivable.id, dueDate: target.receivable.dueDate } : null },
        actor,
        transaction
      );
      await notifyTeam(license, target.status, transaction);
    }
    await audit.record({ ...actor, action: `license.auto_${target.status}`, entityType: 'license', entityId: license.id, ...audit.diffValues(before, licenses.snapshot(license)) }, transaction);
    await licenses.notifyProduct(license, transaction);
    // Solo cuenta como cambio el de estado (mover la fecha de gracia no).
    return statusChanges ? target.status : null;
  });
}

/** Revisa las licencias de una empresa. Devuelve { checked, pastDue, suspended, recovered }. */
async function runForCompany(companyId) {
  const day = await today(companyId);
  const settings = await CompanySetting.findOne({ where: { companyId } });
  const graceDays = settings?.licenseGraceDays ?? 10;
  const rows = await License.findAll({
    where: {
      companyId,
      [Op.or]: [{ status: ['trial', 'active', 'past_due'] }, { status: 'suspended', statusSource: 'auto' }],
    },
    attributes: ['id'],
  });
  const totals = { checked: rows.length, pastDue: 0, suspended: 0, recovered: 0 };
  for (const { id } of rows) {
    const result = await evaluate(id, { day, graceDays });
    if (result === 'past_due') totals.pastDue += 1;
    if (result === 'suspended') totals.suspended += 1;
    if (result === 'active') totals.recovered += 1;
  }
  return totals;
}

module.exports = { runForCompany, evaluate, targetOf };
