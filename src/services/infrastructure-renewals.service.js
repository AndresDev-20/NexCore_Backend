'use strict';

/**
 * Renovaciones próximas (Fase 15, tarea 15.2).
 *
 * Reúne en una sola lista, ordenada por fecha, lo que vence o se renueva desde
 * hoy hasta `days` días adelante, más lo ya vencido que sigue vigente:
 * - servidores no cancelados con `renewsOn`;
 * - dominios activos con `expiresOn`;
 * - servicios no cancelados con `renewsOn`.
 * El precio contratado solo viaja con infrastructure.financial.
 */
const { Op } = require('sequelize');
const { Domain, InfrastructureService, Server } = require('../api/models');
const { tenantWhere } = require('../utils/tenant');
const { addDays, daysBetween } = require('../utils/dates');
const { today } = require('./finance-document.helpers');
const { priceFields } = require('./infrastructure.helpers');

async function upcoming(companyId, { days = 60 } = {}, access) {
  const day = await today(companyId);
  const until = addDays(day, days);
  const [servers, domains, services] = await Promise.all([
    Server.findAll({ where: tenantWhere(companyId, { status: { [Op.ne]: 'cancelled' }, renewsOn: { [Op.lte]: until } }) }),
    Domain.findAll({ where: tenantWhere(companyId, { status: 'active', expiresOn: { [Op.lte]: until } }) }),
    InfrastructureService.findAll({ where: tenantWhere(companyId, { status: { [Op.ne]: 'cancelled' }, renewsOn: { [Op.lte]: until } }) }),
  ]);

  const item = (kind, record, date, extra = {}) => {
    const daysLeft = daysBetween(day, date);
    return {
      kind,
      id: record.id,
      name: record.name,
      date,
      daysLeft,
      isOverdue: daysLeft < 0,
      autoRenew: record.autoRenew,
      status: record.status,
      ...extra,
      ...priceFields(record, access),
    };
  };

  const items = [
    ...servers.map((s) => item('server', s, s.renewsOn)),
    ...domains.map((d) => item('domain', d, d.expiresOn)),
    ...services.map((s) => item('service', s, s.renewsOn, { serviceType: s.type })),
  ].sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));

  return {
    from: day,
    until,
    days,
    overdue: items.filter((i) => i.isOverdue).length,
    items,
  };
}

module.exports = { upcoming };
