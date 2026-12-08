'use strict';

/**
 * Prorrateo de un servidor entre proyectos (Fase 15, tarea 15.1).
 *
 * Un "reparto" es el conjunto de porcentajes vigente desde una fecha. Se
 * define completo cada vez ("desde el 1 de junio: PRJ-0001 50 %, PRJ-0002 30 %"):
 * - El reparto anterior se cierra el día antes; los meses pasados conservan el
 *   suyo (así la rentabilidad de un mes ya cerrado no cambia).
 * - Un reparto nuevo no puede empezar antes del último: no se reescribe el
 *   pasado. Si empieza el MISMO día que el último, lo reemplaza (para corregir
 *   un error al definirlo).
 * - La suma no pasa de 100 %; lo no asignado es costo general de Nexoon. Un
 *   reparto vacío deja todo el servidor como costo general.
 * - Cada proyecto aparece una vez, es de la empresa y no está archivado. No se
 *   asigna un servidor cancelado.
 * - Todo en una transacción con el servidor bloqueado, y en auditoría.
 */
const { Op } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, Project, Server, ServerProject } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { addDays } = require('../utils/dates');
const { addDecimal, compareDecimal, normalizeDecimal, subtractDecimal } = require('../utils/decimal');
const audit = require('./audit.service');
const { invalid } = require('./finance-document.helpers');

const projectInclude = { model: Project, as: 'project', attributes: ['id', 'code', 'name', 'archivedAt'] };

/** Filas → repartos agrupados por fecha de inicio (el más reciente primero). */
function periodsFrom(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = row.validFrom;
    if (!groups.has(key)) groups.set(key, { validFrom: row.validFrom, validTo: row.validTo, projects: [], allocatedPct: '0.00' });
    const group = groups.get(key);
    group.projects.push({ projectId: row.projectId, code: row.project?.code, name: row.project?.name, isArchived: Boolean(row.project?.archivedAt), allocationPct: row.allocationPct });
    group.allocatedPct = addDecimal(group.allocatedPct, row.allocationPct);
  }
  return [...groups.values()]
    .sort((a, b) => b.validFrom.localeCompare(a.validFrom))
    .map((g) => ({
      ...g,
      projects: g.projects.sort((a, b) => compareDecimal(b.allocationPct, a.allocationPct)),
      unallocatedPct: subtractDecimal('100', g.allocatedPct),
    }));
}

async function history(companyId, serverId) {
  const server = await findInCompany(Server, companyId, serverId, { notFoundMessage: 'Servidor no encontrado' });
  const rows = await ServerProject.findAll({ where: { companyId, serverId: server.id }, include: [projectInclude] });
  return periodsFrom(rows);
}

/**
 * Define el reparto vigente desde `effectiveFrom`.
 * data: { effectiveFrom, allocations: [{ projectId, allocationPct }] }
 */
async function setPlan(companyId, serverId, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const server = await findInCompany(Server, companyId, serverId, { lock: transaction.LOCK.UPDATE, transaction, notFoundMessage: 'Servidor no encontrado' });
    if (server.status === 'cancelled') throw AppError.conflict('El servidor está cancelado: reactívalo antes de repartir su costo');

    const items = data.allocations.map((a, i) => ({ ...a, allocationPct: normalizeDecimal(a.allocationPct, 2), index: i }));
    const seen = new Set();
    for (const item of items) {
      if (seen.has(item.projectId)) throw invalid(`allocations[${item.index}].projectId`, 'Ese proyecto ya está en el reparto');
      seen.add(item.projectId);
      if (compareDecimal(item.allocationPct, '0') <= 0 || compareDecimal(item.allocationPct, '100') > 0) {
        throw invalid(`allocations[${item.index}].allocationPct`, 'El porcentaje debe ser mayor que 0 y máximo 100');
      }
    }
    const total = items.reduce((sum, item) => addDecimal(sum, item.allocationPct), '0.00');
    if (compareDecimal(total, '100') > 0) throw invalid('allocations', `El reparto suma ${total} %: no puede pasar de 100 %`);

    if (items.length) {
      const projects = await Project.findAll({ where: tenantWhere(companyId, { id: items.map((i) => i.projectId) }), transaction });
      for (const item of items) {
        const project = projects.find((p) => p.id === item.projectId);
        if (!project) throw invalid(`allocations[${item.index}].projectId`, 'El proyecto no existe en la empresa');
        if (project.archivedAt) throw invalid(`allocations[${item.index}].projectId`, `${project.code} está archivado`);
      }
    }
    if (server.cancelledOn && data.effectiveFrom > server.cancelledOn) {
      throw invalid('effectiveFrom', 'El servidor ya estaba cancelado en esa fecha');
    }

    const latest = await ServerProject.max('validFrom', { where: { companyId, serverId: server.id }, transaction });
    if (latest && data.effectiveFrom < latest) {
      throw AppError.conflict(`Ya hay un reparto desde el ${latest}: el nuevo debe empezar ese día o después (no se reescribe el pasado)`, [
        { field: 'effectiveFrom', message: `Desde el ${latest} o después` },
      ]);
    }

    const before = await ServerProject.findAll({
      where: { companyId, serverId: server.id, validFrom: { [Op.lte]: data.effectiveFrom }, [Op.or]: [{ validTo: null }, { validTo: { [Op.gte]: data.effectiveFrom } }] },
      transaction,
    });
    const oldSplit = before.map((r) => ({ projectId: r.projectId, allocationPct: r.allocationPct, validFrom: r.validFrom }));

    if (latest && data.effectiveFrom === latest) {
      // Corrige el reparto que empieza ese mismo día.
      await ServerProject.destroy({ where: { companyId, serverId: server.id, validFrom: latest }, transaction });
    } else {
      await ServerProject.update(
        { validTo: addDays(data.effectiveFrom, -1) },
        { where: { companyId, serverId: server.id, validFrom: { [Op.lt]: data.effectiveFrom }, [Op.or]: [{ validTo: null }, { validTo: { [Op.gte]: data.effectiveFrom } }] }, transaction }
      );
    }
    if (items.length) {
      await ServerProject.bulkCreate(
        items.map((item) => ({
          companyId,
          serverId: server.id,
          projectId: item.projectId,
          allocationPct: item.allocationPct,
          validFrom: data.effectiveFrom,
          validTo: server.cancelledOn ?? null,
          createdByUserId: actor.userId ?? null,
        })),
        { transaction }
      );
    }

    await audit.record(
      {
        ...actor,
        action: 'server.allocation_changed',
        entityType: 'server',
        entityId: server.id,
        oldValues: { allocations: oldSplit },
        newValues: { effectiveFrom: data.effectiveFrom, allocations: items.map((i) => ({ projectId: i.projectId, allocationPct: i.allocationPct })), unallocatedPct: subtractDecimal('100', total) },
      },
      transaction
    );

    const rows = await ServerProject.findAll({ where: { companyId, serverId: server.id }, include: [projectInclude], transaction });
    return periodsFrom(rows);
  });
}

/**
 * Porcentajes vigentes de un servidor en una fecha (para prorratear una
 * factura en la 15.3). [{ projectId, allocationPct }]
 */
async function allocationAt(companyId, serverId, date, transaction) {
  const rows = await ServerProject.findAll({
    where: { companyId, serverId, validFrom: { [Op.lte]: date }, [Op.or]: [{ validTo: null }, { validTo: { [Op.gte]: date } }] },
    transaction,
  });
  return rows.map((r) => ({ projectId: r.projectId, allocationPct: r.allocationPct }));
}

module.exports = { history, setPlan, allocationAt };
