'use strict';

/**
 * Recordatorios diarios (Fase 21, tarea 21.4).
 *
 * Para cada empresa activa, con su zona horaria, crea avisos internos de:
 * - cuentas por cobrar y por pagar abiertas que vencen en los próximos
 *   REMINDER_DUE_DAYS días (7) y, una vez, las ya vencidas → quien tiene finance.read;
 * - tareas abiertas que vencen hoy o mañana → su responsable;
 * - contratos activos o suspendidos que terminan en REMINDER_RENEWAL_DAYS (30)
 *   días, y cuya fecha de aviso cae en los próximos 7 → su responsable o, sin
 *   él, quien tiene contracts.update;
 * - servidores, dominios y servicios activos que renuevan en 30 días → quien
 *   tiene infrastructure.manage.
 * Cada aviso lleva una clave única por usuario (registro + fecha): correrlo
 * varias veces, o en varias instancias del servidor, no repite avisos.
 * Al final borra los avisos leídos, y los correos enviados o fallidos, con más
 * de NOTIFICATION_RETENTION_DAYS días.
 *
 * - Se programa solo al arrancar el servidor (cada 6 horas).
 * - Manual: npm run jobs:reminders
 */
const { Op } = require('sequelize');
const config = require('../config/env');
const { Client, Company, Contract, Domain, InfrastructureService, Payable, Receivable, Server, Task, Vendor } = require('../api/models');
const { addDays, todayIn } = require('../utils/dates');
const { subtractDecimal } = require('../utils/decimal');
const { OPEN_DOCUMENT_STATUSES } = require('../constants/finance');
const { CLOSED_TASK_STATUSES } = require('../constants/tasks');
const notifications = require('../services/notification.service');
const email = require('../services/email.service');

const INTERVAL_MS = 6 * 60 * 60 * 1000;

/** Monto para mostrar en el aviso: "1000.5" → "COP 1.000,50" (formato por texto, sin pasar por Number). */
function amount(value, currency) {
  const [whole, cents = ''] = String(value).split('.');
  const negative = whole.startsWith('-');
  const digits = negative ? whole.slice(1) : whole;
  return `${currency} ${negative ? '-' : ''}${digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${cents.padEnd(2, '0').slice(0, 2)}`;
}

async function financeReminders(company, today, recipientsOf) {
  const until = addDays(today, config.jobs.reminderDueDays);
  let created = 0;
  for (const [Model, kind, party, PartyModel] of [
    [Receivable, 'receivable', 'client', Client],
    [Payable, 'payable', 'vendor', Vendor],
  ]) {
    const rows = await Model.findAll({
      where: { companyId: company.id, status: OPEN_DOCUMENT_STATUSES, dueDate: { [Op.lte]: until } },
      include: [{ model: PartyModel, as: party, attributes: ['name'] }],
    });
    const users = rows.length ? await recipientsOf('finance.read') : [];
    for (const doc of rows) {
      const overdue = doc.dueDate < today;
      const label = kind === 'receivable' ? 'Cobro' : 'Pago';
      created += await notifications.notify(company.id, users, {
        type: overdue ? 'finance.overdue' : 'finance.due_soon',
        title: overdue ? `${label} vencido: ${doc.code}` : `${label} por vencer: ${doc.code} (${doc.dueDate})`,
        body: `${doc[party]?.name ?? ''} · saldo ${amount(subtractDecimal(doc.total, doc.amountPaid), doc.currencyCode)}`,
        linkType: kind,
        linkId: doc.id,
        // Una vez "por vencer" (por fecha de vencimiento) y una vez "vencida".
        dedupeKey: `${kind}:${doc.id}:${overdue ? 'overdue' : `due:${doc.dueDate}`}`,
      });
    }
  }
  return created;
}

async function taskReminders(company, today) {
  const rows = await Task.findAll({
    where: { companyId: company.id, status: { [Op.notIn]: CLOSED_TASK_STATUSES }, assigneeEmployeeId: { [Op.ne]: null }, dueDate: { [Op.between]: [today, addDays(today, 1)] } },
  });
  let created = 0;
  for (const task of rows) {
    const userId = await notifications.userOfEmployee(company.id, task.assigneeEmployeeId);
    created += await notifications.notify(company.id, [userId], {
      type: 'task.due_soon',
      title: `${task.dueDate === today ? 'Vence hoy' : 'Vence mañana'}: ${task.title}`,
      linkType: 'task',
      linkId: task.id,
      dedupeKey: `task:${task.id}:due:${task.dueDate}`,
    });
  }
  return created;
}

async function contractReminders(company, today, recipientsOf) {
  const rows = await Contract.findAll({
    where: { companyId: company.id, status: ['active', 'suspended'], endDate: { [Op.between]: [today, addDays(today, config.jobs.reminderRenewalDays)] } },
  });
  let created = 0;
  for (const c of rows) {
    const users = c.ownerUserId ? [c.ownerUserId] : await recipientsOf('contracts.update');
    created += await notifications.notify(company.id, users, {
      type: 'contract.ending',
      title: `Termina ${c.code} el ${c.endDate}`,
      body: `${c.title}${c.autoRenew ? ' · se renueva automáticamente' : ''}`,
      linkType: 'contract',
      linkId: c.id,
      dedupeKey: `contract:${c.id}:end:${c.endDate}`,
    });
    if (c.noticeDays) {
      const notice = addDays(c.endDate, -c.noticeDays);
      if (notice >= today && notice <= addDays(today, 7)) {
        created += await notifications.notify(company.id, users, {
          type: 'contract.notice',
          title: `Fecha de aviso de ${c.code}: ${notice}`,
          body: `Avisar ${c.noticeDays} días antes del fin (${c.endDate}) · ${c.title}`,
          linkType: 'contract',
          linkId: c.id,
          dedupeKey: `contract:${c.id}:notice:${c.endDate}`,
        });
      }
    }
  }
  return created;
}

async function renewalReminders(company, today, recipientsOf) {
  const between = { [Op.between]: [today, addDays(today, config.jobs.reminderRenewalDays)] };
  const [servers, domains, services] = await Promise.all([
    Server.findAll({ where: { companyId: company.id, status: 'active', renewsOn: between } }),
    Domain.findAll({ where: { companyId: company.id, status: 'active', expiresOn: between } }),
    InfrastructureService.findAll({ where: { companyId: company.id, status: 'active', renewsOn: between } }),
  ]);
  const items = [
    ...servers.map((s) => ['server', s, s.renewsOn, `Renueva el servidor ${s.name}`]),
    ...domains.map((d) => ['domain', d, d.expiresOn, `Vence el dominio ${d.name}`]),
    ...services.map((s) => ['service', s, s.renewsOn, `Renueva el servicio ${s.name}`]),
  ];
  const users = items.length ? await recipientsOf('infrastructure.manage') : [];
  let created = 0;
  for (const [kind, row, date, title] of items) {
    created += await notifications.notify(company.id, users, {
      type: 'infrastructure.renewal',
      title: `${title} (${date})`,
      body: row.autoRenew ? 'Renovación automática' : 'Renovación manual: revisa el pago',
      linkType: kind,
      linkId: row.id,
      dedupeKey: `${kind}:${row.id}:renew:${date}`,
    });
  }
  return created;
}

/** Ejecuta los recordatorios de todas las empresas activas. Devuelve los avisos creados por tipo. */
async function runReminders(now = new Date()) {
  const companies = await Company.findAll({ where: { status: 'active' } });
  const totals = { finance: 0, tasks: 0, contracts: 0, renewals: 0, purged: 0, emailsPurged: 0 };
  for (const company of companies) {
    const today = todayIn(company.timezone || config.app.timezone);
    const cache = new Map();
    const recipientsOf = async (key) => {
      if (!cache.has(key)) cache.set(key, await notifications.usersWithPermission(company.id, key));
      return cache.get(key);
    };
    totals.finance += await financeReminders(company, today, recipientsOf);
    totals.tasks += await taskReminders(company, today);
    totals.contracts += await contractReminders(company, today, recipientsOf);
    totals.renewals += await renewalReminders(company, today, recipientsOf);
  }
  totals.purged = await notifications.purgeRead(config.jobs.notificationRetentionDays, now);
  totals.emailsPurged = await email.purgeFinished(config.jobs.notificationRetentionDays, now);
  return totals;
}

async function safeRun(logger) {
  try {
    const t = await runReminders();
    const total = t.finance + t.tasks + t.contracts + t.renewals;
    if (total > 0 || t.purged > 0 || t.emailsPurged > 0) logger.log(`[jobs] Recordatorios: ${total} avisos nuevos (finanzas ${t.finance}, tareas ${t.tasks}, contratos ${t.contracts}, renovaciones ${t.renewals}); ${t.purged} leídos y ${t.emailsPurged} correos depurados`);
  } catch (error) {
    logger.error('[jobs] Error en los recordatorios:', error.message);
  }
}

/** Programa los recordatorios. Devuelve una función para detenerlos (apagado ordenado). */
function scheduleReminders(logger = console) {
  const firstRun = setTimeout(() => safeRun(logger), 2 * 60 * 1000);
  const interval = setInterval(() => safeRun(logger), INTERVAL_MS);
  firstRun.unref();
  interval.unref();
  return () => {
    clearTimeout(firstRun);
    clearInterval(interval);
  };
}

// Ejecución manual: npm run jobs:reminders
if (require.main === module) {
  const { sequelize } = require('../api/models');
  runReminders()
    .then((t) => console.log('Recordatorios:', t))
    .catch((error) => {
      console.error('Error:', error.message);
      process.exitCode = 1;
    })
    .finally(() => sequelize.close());
}

module.exports = { runReminders, scheduleReminders };
