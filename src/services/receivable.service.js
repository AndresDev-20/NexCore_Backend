'use strict';

/**
 * Cuentas por cobrar (Fase 13, tarea 13.2): lo que los clientes le deben a
 * Nexoon. El ciclo (borrador → emitida → anulada) está en
 * finance-document.service.js. Propio de las cuentas por cobrar:
 * - Tercero: cliente activo (no archivado). Categoría de INGRESO.
 * - Proyecto opcional: si tiene cliente, debe ser el mismo.
 * - Código CXC-0001 (prefijo de Preferencias).
 * - Cobros recurrentes (17.3): guardan su servicio y período. En borrador el
 *   cliente y la moneda no cambian. Eliminar el borrador del ÚLTIMO período
 *   cobrado de un servicio lo devuelve a "por cobrar" (se generará de nuevo);
 *   uno anterior no se elimina: se emite y se anula si no corresponde.
 */
const { Client, Receivable, RecurringService } = require('../api/models');
const AppError = require('../utils/AppError');
const audit = require('./audit.service');
const { RECEIVABLE_SEQUENCE } = require('../constants/finance');
const { createDocumentService } = require('./finance-document.service');

module.exports = createDocumentService({
  Model: Receivable,
  entity: 'receivable',
  label: 'Cuenta por cobrar',
  partyField: 'clientId',
  partyAs: 'client',
  PartyModel: Client,
  partyLabel: 'El cliente',
  partyAttributes: ['id', 'name', 'archivedAt'],
  categoryType: 'income',
  sequence: RECEIVABLE_SEQUENCE,
  prefixSetting: 'receivableCodePrefix',
  defaultPrefix: 'CXC-',
  projectError: (project, values) => (project.clientId && project.clientId !== values.clientId ? 'El proyecto es de otro cliente' : null),
  recurringLink: true,
  beforeRemoveDraft: async (doc, actor, transaction) => {
    if (!doc.recurringServiceId) return;
    const service = await RecurringService.findOne({ where: { id: doc.recurringServiceId, companyId: doc.companyId }, lock: transaction.LOCK.UPDATE, transaction });
    const { nextBillingDateOf } = require('./recurring-service.service');
    const lastIndex = service.nextPeriodIndex - 1;
    if (lastIndex < 0 || nextBillingDateOf(service, lastIndex) !== doc.periodStart) {
      throw AppError.conflict('Solo se elimina el borrador del último período cobrado del servicio. Emite este y anúlalo si no corresponde.');
    }
    const before = { nextPeriodIndex: service.nextPeriodIndex, nextBillingDate: service.nextBillingDate };
    const changes = { nextPeriodIndex: lastIndex, nextBillingDate: service.status === 'ended' ? null : doc.periodStart };
    await service.update(changes, { transaction });
    await audit.record(
      { ...actor, action: 'recurring_service.period_reopened', entityType: 'recurring_service', entityId: service.id, oldValues: before, newValues: { ...changes, receivableId: doc.id } },
      transaction
    );
  },
});
