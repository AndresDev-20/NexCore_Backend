'use strict';

/**
 * Vista unificada del calendario (Fase 21, tarea 21.3).
 *
 * Junta en un solo listado, para un rango de fechas, lo que el usuario puede
 * ver de cada módulo. Nada se copia: se lee de donde ya está.
 *   events      eventos propios (calendar.read)
 *   tasks       fechas límite de tareas abiertas (tasks.read, proyectos visibles)
 *   milestones  entregas pendientes de proyectos (projects.read, proyectos visibles)
 *   receivables vencimientos de cuentas por cobrar abiertas (finance.read)
 *   payables    vencimientos de cuentas por pagar abiertas (finance.read)
 *   contracts   fin y fecha de aviso de contratos activos o suspendidos (contracts.read)
 *   renewals    renovaciones de servidores, dominios y servicios activos (infrastructure.read)
 *   activities  seguimientos del CRM pendientes (clients.read)
 *   coffee      próximas labores del plan de NexCoffe (coffee.read, Fase 34)
 * `mine` deja solo lo propio: mis eventos (creados o invitado), mis tareas y
 * mis seguimientos. Los importes llegan como texto decimal.
 */
const { Op } = require('sequelize');
const AppError = require('../utils/AppError');
const {
  Client, ClientActivity, Contract, Domain, InfrastructureService, Payable, Project, ProjectMilestone, Receivable, Server, Task, Vendor,
} = require('../api/models');
const { tenantWhere } = require('../utils/tenant');
const { addDays, dateIn, daysBetween } = require('../utils/dates');
const { subtractDecimal } = require('../utils/decimal');
const { OPEN_DOCUMENT_STATUSES } = require('../constants/finance');
const { CLOSED_TASK_STATUSES } = require('../constants/tasks');
const { resolveScope, applyScope } = require('./project-access.service');
const { myEmployeeId } = require('./task.service');
const currencyService = require('./currency.service');
const events = require('./calendar-event.service');

const SOURCES = ['events', 'tasks', 'milestones', 'receivables', 'payables', 'contracts', 'renewals', 'activities', 'coffee'];
const PERMISSION = { events: null, tasks: 'tasks', milestones: 'projects', receivables: 'finance', payables: 'finance', contracts: 'contracts', renewals: 'infrastructure', activities: 'clients', coffee: 'coffee' };
const MINE_SOURCES = new Set(['events', 'tasks', 'activities']);
const MAX_DAYS = 93;

const item = (source, id, title, date, extra = {}) => ({ key: `${source}:${id}${extra.keySuffix ?? ''}`, source, id, title, date, allDay: true, startsAt: null, endsAt: null, ...extra, keySuffix: undefined });

async function projectWhere(companyId, actor) {
  const scope = await resolveScope(companyId, actor);
  return applyScope({}, companyId, scope);
}

const loaders = {
  async events(companyId, range, actor, { timezone }) {
    const rows = await events.listInRange(companyId, range, actor);
    return rows
      .map((e) => {
        if (e.allDay) {
          return item('events', e.id, e.title, e.startDate, { endDate: e.endDate, meta: { type: e.type, visibility: e.visibility, location: e.location, attendees: e.attendees.length } });
        }
        return item('events', e.id, e.title, dateIn(e.startsAt, timezone), { allDay: false, startsAt: e.startsAt, endsAt: e.endsAt, meta: { type: e.type, visibility: e.visibility, location: e.location, attendees: e.attendees.length } });
      })
      .filter((i) => (i.endDate ?? i.date) >= range.from && i.date <= range.to);
  },

  async tasks(companyId, { from, to, mine }, actor, { today }) {
    const where = tenantWhere(companyId, { dueDate: { [Op.between]: [from, to] }, status: { [Op.notIn]: CLOSED_TASK_STATUSES } });
    if (mine) {
      const me = await myEmployeeId(companyId, actor.userId);
      if (!me) return [];
      where.assigneeEmployeeId = me;
    }
    const rows = await Task.findAll({
      where,
      include: [{ model: Project, as: 'project', attributes: ['id', 'code', 'name'], where: await projectWhere(companyId, actor), required: true }],
      order: [['dueDate', 'ASC']],
    });
    return rows.map((t) => item('tasks', t.id, t.title, t.dueDate, { meta: { project: t.project.code, priority: t.priority, status: t.status, isOverdue: t.dueDate < today } }));
  },

  async milestones(companyId, { from, to }, actor, { today }) {
    const rows = await ProjectMilestone.findAll({
      where: tenantWhere(companyId, { status: 'pending', dueDate: { [Op.between]: [from, to] } }),
      include: [{ model: Project, as: 'project', attributes: ['id', 'code', 'name'], where: await projectWhere(companyId, actor), required: true }],
      order: [['dueDate', 'ASC']],
    });
    return rows.map((m) => item('milestones', m.id, m.title, m.dueDate, { meta: { projectId: m.project.id, project: m.project.code, isOverdue: m.dueDate < today } }));
  },

  async receivables(companyId, { from, to }, actor, { today }) {
    const rows = await Receivable.findAll({
      where: tenantWhere(companyId, { status: OPEN_DOCUMENT_STATUSES, dueDate: { [Op.between]: [from, to] } }),
      include: [{ model: Client, as: 'client', attributes: ['id', 'name'] }],
      order: [['dueDate', 'ASC']],
    });
    return rows.map((r) =>
      item('receivables', r.id, `${r.code} · ${r.client?.name ?? ''}`, r.dueDate, {
        meta: { code: r.code, party: r.client?.name ?? null, currencyCode: r.currencyCode, balance: subtractDecimal(r.total, r.amountPaid), isOverdue: r.dueDate < today },
      })
    );
  },

  async payables(companyId, { from, to }, actor, { today }) {
    const rows = await Payable.findAll({
      where: tenantWhere(companyId, { status: OPEN_DOCUMENT_STATUSES, dueDate: { [Op.between]: [from, to] } }),
      include: [{ model: Vendor, as: 'vendor', attributes: ['id', 'name'] }],
      order: [['dueDate', 'ASC']],
    });
    return rows.map((p) =>
      item('payables', p.id, `${p.code} · ${p.vendor?.name ?? ''}`, p.dueDate, {
        meta: { code: p.code, party: p.vendor?.name ?? null, currencyCode: p.currencyCode, balance: subtractDecimal(p.total, p.amountPaid), isOverdue: p.dueDate < today },
      })
    );
  },

  /** Fin del contrato y, si tiene aviso, la fecha límite para avisar (fin − días de aviso). */
  async contracts(companyId, { from, to }) {
    const rows = await Contract.findAll({
      where: tenantWhere(companyId, { status: ['active', 'suspended'], endDate: { [Op.between]: [from, addDays(to, 366)] } }),
      include: [{ model: Client, as: 'client', attributes: ['id', 'name'] }],
      order: [['endDate', 'ASC']],
    });
    const out = [];
    for (const c of rows) {
      const meta = { code: c.code, client: c.client?.name ?? null, autoRenew: c.autoRenew };
      if (c.endDate >= from && c.endDate <= to) out.push(item('contracts', c.id, `Termina ${c.code} · ${c.title}`, c.endDate, { keySuffix: ':end', meta: { ...meta, kind: 'end' } }));
      if (c.noticeDays) {
        const notice = addDays(c.endDate, -c.noticeDays);
        if (notice >= from && notice <= to) out.push(item('contracts', c.id, `Aviso ${c.code} · ${c.title}`, notice, { keySuffix: ':notice', meta: { ...meta, kind: 'notice', daysToEnd: daysBetween(notice, c.endDate) } }));
      }
    }
    return out;
  },

  async renewals(companyId, { from, to }) {
    const between = { [Op.between]: [from, to] };
    const [servers, domains, services] = await Promise.all([
      Server.findAll({ where: tenantWhere(companyId, { status: 'active', renewsOn: between }), attributes: ['id', 'name', 'renewsOn', 'autoRenew'] }),
      Domain.findAll({ where: tenantWhere(companyId, { status: 'active', expiresOn: between }), attributes: ['id', 'name', 'expiresOn', 'autoRenew'] }),
      InfrastructureService.findAll({ where: tenantWhere(companyId, { status: 'active', renewsOn: between }), attributes: ['id', 'name', 'renewsOn', 'autoRenew'] }),
    ]);
    return [
      ...servers.map((s) => item('renewals', s.id, `Servidor ${s.name}`, s.renewsOn, { meta: { kind: 'server', autoRenew: s.autoRenew } })),
      ...domains.map((d) => item('renewals', d.id, `Dominio ${d.name}`, d.expiresOn, { meta: { kind: 'domain', autoRenew: d.autoRenew } })),
      ...services.map((s) => item('renewals', s.id, `Servicio ${s.name}`, s.renewsOn, { meta: { kind: 'service', autoRenew: s.autoRenew } })),
    ];
  },

  async activities(companyId, { fromInstant, toInstant, from, to, mine }, actor, { timezone }) {
    const where = tenantWhere(companyId, { completedAt: null, scheduledAt: { [Op.between]: [fromInstant, toInstant] } });
    if (mine) where.assignedUserId = actor.userId;
    const rows = await ClientActivity.findAll({ where, include: [{ model: Client, as: 'client', attributes: ['id', 'name'] }], order: [['scheduledAt', 'ASC']] });
    return rows
      .map((a) =>
        item('activities', a.id, a.subject, dateIn(a.scheduledAt, timezone), {
          allDay: false,
          startsAt: a.scheduledAt,
          meta: { type: a.type, client: a.client?.name ?? null, clientId: a.clientId, assignedUserId: a.assignedUserId },
        })
      )
      .filter((i) => i.date >= from && i.date <= to);
  },

  /** Próxima fecha de cada labor activa del plan de NexCoffe (las vencidas, en su fecha). */
  async coffee(companyId, { from, to }) {
    const { ACTIVITY_LABELS } = require('../constants/coffee');
    const plans = await require('./coffee-care-plan.service').list(companyId);
    return plans
      .filter((p) => p.nextDue && p.nextDue >= from && p.nextDue <= to)
      .map((p) =>
        item('coffee', p.id, `${ACTIVITY_LABELS[p.activityType]} · ${p.lot?.name ?? 'Toda la finca'}`, p.nextDue, {
          meta: { activityType: p.activityType, lot: p.lot?.name ?? null, lastDone: p.lastDone, dueStatus: p.dueStatus },
        })
      );
  },
};

/**
 * feed(companyId, { from, to, sources?, mine? }, actor)
 * actor: { userId, canSeeAll, isSuperadmin, can: { tasks, projects, finance, contracts, infrastructure, clients } }
 */
async function feed(companyId, filters, actor) {
  const { from, to } = filters;
  if (from > to) throw AppError.validation([{ field: 'from', location: 'query', message: 'La fecha inicial no puede ser posterior a la final' }]);
  if (daysBetween(from, to) > MAX_DAYS) throw AppError.validation([{ field: 'to', location: 'query', message: `El rango máximo es de ${MAX_DAYS} días` }]);

  const { timezone } = await currencyService.getBaseCurrency(companyId);
  const today = dateIn(new Date(), timezone);
  // Instantes que cubren los días locales del rango (un día de margen a cada lado; luego se filtra por fecha local).
  const range = { from, to, fromInstant: new Date(`${addDays(from, -1)}T00:00:00Z`), toInstant: new Date(`${addDays(to, 1)}T23:59:59.999Z`), mine: Boolean(filters.mine) };

  const allowed = SOURCES.filter((s) => !PERMISSION[s] || actor.can[PERMISSION[s]]);
  const requested = (filters.sources?.length ? filters.sources : SOURCES).filter((s) => allowed.includes(s) && (!range.mine || MINE_SOURCES.has(s)));

  const lists = await Promise.all(requested.map((s) => loaders[s](companyId, range, actor, { timezone, today })));
  const items = lists.flat().sort((a, b) => a.date.localeCompare(b.date) || (a.allDay === b.allDay ? 0 : a.allDay ? -1 : 1) || String(a.startsAt ?? '').localeCompare(String(b.startsAt ?? '')) || a.title.localeCompare(b.title, 'es'));
  return { from, to, today, timezone, sources: requested, available: allowed, items };
}

module.exports = { feed, SOURCES };
