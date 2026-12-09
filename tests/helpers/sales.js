'use strict';

/**
 * Ventas de proyectos para las pruebas (Fase 32): desde la Fase 32 un proyecto
 * no tiene cliente; para facturarle a un cliente o hacerle un contrato del
 * proyecto, ese cliente debe haberlo comprado. Registra una venta mínima
 * (regalo, sin cuotas) directamente en la base.
 */
const { randomUUID } = require('node:crypto');
const { ProjectSale } = require('../../src/api/models');

async function sellProject(project, clientId, extra = {}) {
  return ProjectSale.create({
    companyId: project.companyId,
    code: `VEN-T${randomUUID().slice(0, 8)}`,
    projectId: project.id,
    clientId,
    saleDate: '2025-01-01',
    currencyCode: project.currencyCode ?? 'COP',
    agreedPrice: '0',
    ...extra,
  });
}

/** Borra las ventas de esos proyectos (antes de borrar los proyectos o los clientes). */
async function removeSales(where) {
  await ProjectSale.destroy({ where });
}

module.exports = { sellProject, removeSales };
