'use strict';

/**
 * Quién compró cada proyecto (Fase 32): los clientes con una venta vigente
 * (no cancelada). Lo usan las reglas de contratos, cuentas por cobrar y
 * dominios, las listas de los formularios y la rentabilidad. Sin dependencias
 * de otros servicios para no crear ciclos.
 */
const { Op } = require('sequelize');
const { Client, ProjectSale } = require('../api/models');

const ACTIVE = { [Op.ne]: 'cancelled' };

/** ¿El cliente compró el proyecto (venta no cancelada)? */
async function hasBought(companyId, projectId, clientId, transaction) {
  if (!projectId || !clientId) return false;
  const sale = await ProjectSale.findOne({ where: { companyId, projectId, clientId, status: ACTIVE }, attributes: ['id'], transaction });
  return Boolean(sale);
}

/**
 * Compradores por proyecto: Map(projectId → [{ id, name }]) ordenados por
 * nombre, sin repetir. projectIds opcional (todos los de la empresa).
 */
async function buyersByProject(companyId, projectIds = null, { transaction } = {}) {
  if (Array.isArray(projectIds) && projectIds.length === 0) return new Map();
  const where = { companyId, status: ACTIVE };
  if (projectIds) where.projectId = projectIds;
  const sales = await ProjectSale.findAll({
    where,
    attributes: ['projectId', 'clientId'],
    include: [{ model: Client, as: 'client', attributes: ['id', 'name'] }],
    transaction,
  });
  const map = new Map();
  for (const sale of sales) {
    const list = map.get(sale.projectId) ?? [];
    if (!list.some((c) => c.id === sale.clientId)) list.push({ id: sale.client.id, name: sale.client.name });
    map.set(sale.projectId, list);
  }
  for (const list of map.values()) list.sort((a, b) => a.name.localeCompare(b.name, 'es'));
  return map;
}

module.exports = { hasBought, buyersByProject };
