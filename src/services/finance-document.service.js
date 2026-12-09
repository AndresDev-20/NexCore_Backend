'use strict';

/**
 * Ciclo común de los documentos financieros: cuentas por cobrar (13.2) y por
 * pagar (13.3). Cada uno lo configura con su modelo, su tercero (cliente o
 * proveedor), el tipo de categoría y su consecutivo.
 *
 * Reglas:
 * - Se crean como BORRADOR (finance.create): se editan (finance.update) y se
 *   pueden eliminar; aún no son un compromiso ni consumen número.
 * - EMITIR (finance.approve) asigna el código, fija la tasa de cambio del día
 *   de emisión (registrada o escrita) y el total en la moneda base. Desde ahí
 *   los importes, el tercero, la moneda y las fechas no cambian: solo el número
 *   de factura externa y las notas.
 * - ANULAR (finance.void) exige motivo y que no tenga pagos aplicados.
 * - El total = subtotal + IVA lo calcula el servidor con aritmética exacta.
 * - Tercero activo de la empresa (no archivado). Categoría del tipo correcto y
 *   activa. Vencimiento >= emisión (por defecto, el plazo de Preferencias).
 * - Vencido = emitido con saldo y vencimiento pasado (calculado).
 * - Todo queda en auditoría, en la misma transacción.
 */
const { Op, UniqueConstraintError } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, Category, CompanySetting, Contract, FinancialAccount, Payment, PaymentAllocation, Project, ProjectSale, RecurringService, Server, User } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { compareDecimal } = require('../utils/decimal');
const { INCURRED_DOCUMENT_STATUSES, OPEN_DOCUMENT_STATUSES } = require('../constants/finance');
const currencyService = require('./currency.service');
const sequenceService = require('./sequence.service');
const audit = require('./audit.service');
const { computeTotals, defaultDueDate, today, resolveRate, derived, invalid } = require('./finance-document.helpers');

const SORT_FIELDS = { issueDate: 'issueDate', dueDate: 'dueDate', total: 'total', code: 'code', createdAt: 'createdAt' };
const userAttributes = ['id', 'fullName'];

/**
 * @param {object} config
 * @param {import('sequelize').ModelStatic} config.Model
 * @param {string} config.entity             'receivable' | 'payable' (auditoría)
 * @param {string} config.label              'Cuenta por cobrar' (mensajes)
 * @param {string} config.partyField         'clientId' | 'vendorId'
 * @param {string} config.partyAs            alias de la asociación ('client' | 'vendor')
 * @param {import('sequelize').ModelStatic} config.PartyModel
 * @param {string} config.partyLabel         'El cliente' | 'El proveedor'
 * @param {string[]} config.partyAttributes
 * @param {'income'|'expense'} config.categoryType
 * @param {string} config.sequence           nombre del consecutivo
 * @param {string} config.prefixSetting      campo de CompanySetting con el prefijo
 * @param {string} config.defaultPrefix
 * @param {(project, values, transaction) => Promise<string|null>|string|null} [config.projectError] regla extra del proyecto
 * @param {() => Error} [config.duplicateError] cuando choca un índice único distinto del código
 * @param {boolean} [config.serverLink] admite `serverId` (cuentas por pagar de servidores, excluyente con el proyecto)
 * @param {boolean} [config.recurringLink] guarda el servicio recurrente y el período que cubre (cuentas por cobrar, 17.3)
 * @param {boolean} [config.saleLink] cuota de una venta de proyecto (cuentas por cobrar, Fase 32; solo la fija la venta)
 * @param {(doc, transaction) => Promise<void>} [config.beforeRemoveDraft] regla extra al eliminar un borrador
 */
function createDocumentService(config) {
  const { Model, entity, label, partyField, partyAs, PartyModel, partyLabel, categoryType } = config;
  const lower = label.charAt(0).toLowerCase() + label.slice(1);

  const links = config.serverLink ? ['projectId', 'serverId'] : ['projectId'];
  const recurringFields = config.recurringLink ? ['recurringServiceId', 'periodStart', 'periodEnd'] : [];
  const saleFields = config.saleLink ? ['projectSaleId'] : [];
  const FIELDS = [
    'code', partyField, ...links, ...recurringFields, ...saleFields, 'categoryId', 'concept', 'notes', 'externalInvoiceNumber', 'issueDate', 'dueDate',
    'currencyCode', 'subtotal', 'taxAmount', 'total', 'amountPaid', 'exchangeRate', 'totalBase', 'status', 'voidReason',
  ];
  const DRAFT_EDITABLE = [
    partyField, ...links, 'categoryId', 'concept', 'notes', 'externalInvoiceNumber', 'issueDate', 'dueDate',
    'currencyCode', 'subtotal', 'taxAmount',
  ];
  /** Lo único que se corrige en un documento emitido (no son importes). */
  const ISSUED_EDITABLE = ['notes', 'externalInvoiceNumber'];

  const includes = [
    { model: PartyModel, as: partyAs, attributes: config.partyAttributes },
    { model: Project, as: 'project', attributes: ['id', 'code', 'name'] },
    ...(config.serverLink ? [{ model: Server, as: 'server', attributes: ['id', 'name', 'status'] }] : []),
    ...(config.recurringLink
      ? [
          {
            model: RecurringService,
            as: 'recurringService',
            attributes: ['id', 'name', 'contractId'],
            include: [{ model: Contract, as: 'contract', attributes: ['id', 'code', 'title'] }],
          },
        ]
      : []),
    ...(config.saleLink ? [{ model: ProjectSale, as: 'projectSale', attributes: ['id', 'code', 'status'] }] : []),
    { model: Category, as: 'category', attributes: ['id', 'name'] },
    { model: User, as: 'issuedBy', attributes: userAttributes, paranoid: false },
    { model: User, as: 'voidedBy', attributes: userAttributes, paranoid: false },
  ];

  const notFoundMessage = `${label} no encontrada`;

  function serialize(doc, currentDay) {
    const party = doc[partyAs];
    return {
      id: doc.id,
      code: doc.code,
      status: doc.status,
      [partyAs]: party ? { id: party.id, name: party.name, isArchived: Boolean(party.archivedAt) } : null,
      project: doc.project ? { id: doc.project.id, code: doc.project.code, name: doc.project.name } : null,
      ...(config.serverLink ? { server: doc.server ? { id: doc.server.id, name: doc.server.name, status: doc.server.status } : null } : {}),
      ...(config.recurringLink
        ? {
            recurringService: doc.recurringService
              ? {
                  id: doc.recurringService.id,
                  name: doc.recurringService.name,
                  contract: doc.recurringService.contract
                    ? { id: doc.recurringService.contract.id, code: doc.recurringService.contract.code, title: doc.recurringService.contract.title }
                    : null,
                }
              : null,
            periodStart: doc.periodStart,
            periodEnd: doc.periodEnd,
          }
        : {}),
      ...(config.saleLink ? { projectSale: doc.projectSale ? { id: doc.projectSale.id, code: doc.projectSale.code, status: doc.projectSale.status } : null } : {}),
      category: doc.category ? { id: doc.category.id, name: doc.category.name } : null,
      concept: doc.concept,
      notes: doc.notes,
      externalInvoiceNumber: doc.externalInvoiceNumber,
      issueDate: doc.issueDate,
      dueDate: doc.dueDate,
      currencyCode: doc.currencyCode,
      subtotal: doc.subtotal,
      taxAmount: doc.taxAmount,
      total: doc.total,
      amountPaid: doc.amountPaid,
      ...derived(doc, currentDay),
      exchangeRate: doc.exchangeRate,
      totalBase: doc.totalBase,
      issuedAt: doc.issuedAt,
      issuedBy: doc.issuedBy ? { id: doc.issuedBy.id, fullName: doc.issuedBy.fullName } : null,
      voidedAt: doc.voidedAt,
      voidedBy: doc.voidedBy ? { id: doc.voidedBy.id, fullName: doc.voidedBy.fullName } : null,
      voidReason: doc.voidReason,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
    };
  }

  const snapshot = (doc) => Object.fromEntries(FIELDS.map((f) => [f, doc[f] ?? null]));

  async function assertRelations(companyId, values, changed, transaction) {
    if (changed.has(partyField)) {
      const party = await PartyModel.findOne({ where: tenantWhere(companyId, { id: values[partyField] }), transaction });
      if (!party) throw invalid(partyField, `${partyLabel} no existe en la empresa`);
      if (party.archivedAt) throw invalid(partyField, `${partyLabel} está archivado`);
    }
    if (values.projectId && (changed.has('projectId') || changed.has(partyField))) {
      const project = await Project.findOne({ where: tenantWhere(companyId, { id: values.projectId }), transaction });
      if (!project) throw invalid('projectId', 'El proyecto no existe en la empresa');
      const message = await config.projectError?.(project, values, transaction);
      if (message) throw invalid('projectId', message);
    }
    if (config.serverLink) await assertServer(companyId, values, changed, transaction);
    if (changed.has('categoryId')) {
      const category = await Category.findOne({ where: tenantWhere(companyId, { id: values.categoryId }), transaction });
      if (!category) throw invalid('categoryId', 'La categoría no existe en la empresa');
      if (category.type !== categoryType) {
        throw invalid('categoryId', categoryType === 'income' ? 'Debe ser una categoría de ingreso' : 'Debe ser una categoría de gasto');
      }
      if (!category.isActive) throw invalid('categoryId', 'La categoría está inactiva');
    }
    if (changed.has('currencyCode')) await currencyService.assertActiveCurrency(companyId, values.currencyCode, transaction);
    if (values.dueDate < values.issueDate) throw invalid('dueDate', 'El vencimiento no puede ser anterior a la emisión');
  }

  /**
   * Servidor (solo cuentas por pagar): de la empresa, excluyente con el
   * proyecto (el costo va directo a un proyecto o se prorratea, nunca ambos) y,
   * si está cancelado, la factura no puede ser posterior a la cancelación.
   */
  async function assertServer(companyId, values, changed, transaction) {
    if (values.serverId && values.projectId) {
      throw invalid(
        changed.has('serverId') ? 'serverId' : 'projectId',
        'Una cuenta por pagar va a un proyecto o a un servidor, no a ambos: el costo del servidor ya se reparte entre sus proyectos'
      );
    }
    if (!values.serverId || !(changed.has('serverId') || changed.has('issueDate'))) return;
    const server = await Server.findOne({ where: tenantWhere(companyId, { id: values.serverId }), transaction });
    if (!server) throw invalid('serverId', 'El servidor no existe en la empresa');
    if (server.status === 'cancelled' && server.cancelledOn && values.issueDate > server.cancelledOn) {
      throw invalid('serverId', `El servidor se canceló el ${server.cancelledOn}: la factura no puede ser posterior`);
    }
  }

  async function lock(companyId, id, transaction) {
    return findInCompany(Model, companyId, id, { lock: transaction.LOCK.UPDATE, transaction, notFoundMessage });
  }

  async function reload(doc, companyId, transaction) {
    await doc.reload({ include: includes, transaction });
    return serialize(doc, await today(companyId, transaction));
  }

  /** Traduce choques de índices únicos a 409 con mensaje claro. */
  async function guarded(work) {
    try {
      return await work();
    } catch (error) {
      if (error instanceof UniqueConstraintError) {
        const onCode = Object.keys(error.fields ?? {}).some((f) => f === 'code' || f.endsWith('code_unique'));
        if (!onCode && config.duplicateError) throw config.duplicateError();
        throw AppError.conflict(`El código de la ${lower} ya existe: revisa el prefijo en Preferencias e inténtalo de nuevo`);
      }
      throw error;
    }
  }

  /* ---------------------------------------------------------------- */

  async function list(companyId, filters) {
    const { page, limit, offset } = getPagination(filters);
    const where = tenantWhere(companyId);
    const currentDay = await today(companyId);

    if (filters.status === 'open') where.status = OPEN_DOCUMENT_STATUSES;
    else if (filters.status === 'incurred') where.status = INCURRED_DOCUMENT_STATUSES;
    else if (filters.status === 'overdue') Object.assign(where, { status: OPEN_DOCUMENT_STATUSES, dueDate: { [Op.lt]: currentDay } });
    else if (filters.status) where.status = filters.status;
    if (filters[partyField]) where[partyField] = filters[partyField];
    if (filters.projectId) where.projectId = filters.projectId;
    if (config.serverLink && filters.serverId) where.serverId = filters.serverId;
    if (config.recurringLink && filters.recurringServiceId) where.recurringServiceId = filters.recurringServiceId;
    if (config.recurringLink && filters.recurring !== undefined) where.recurringServiceId = filters.recurring ? { [Op.ne]: null } : null;
    if (filters.categoryId) where.categoryId = filters.categoryId;
    if (filters.currencyCode) where.currencyCode = filters.currencyCode;
    if (filters.issueFrom || filters.issueTo) {
      where.issueDate = { ...(filters.issueFrom ? { [Op.gte]: filters.issueFrom } : {}), ...(filters.issueTo ? { [Op.lte]: filters.issueTo } : {}) };
    }
    if (filters.dueFrom || filters.dueTo) {
      where.dueDate = { ...(where.dueDate ?? {}), ...(filters.dueFrom ? { [Op.gte]: filters.dueFrom } : {}), ...(filters.dueTo ? { [Op.lte]: filters.dueTo } : {}) };
    }
    if (filters.search) {
      const term = `%${filters.search}%`;
      where[Op.or] = [{ code: { [Op.like]: term } }, { concept: { [Op.like]: term } }, { externalInvoiceNumber: { [Op.like]: term } }];
    }

    const sortField = SORT_FIELDS[filters.sort] ?? 'issueDate';
    const order = filters.order === 'asc' ? 'ASC' : filters.order === 'desc' ? 'DESC' : sortField === 'dueDate' ? 'ASC' : 'DESC';

    const { rows, count } = await Model.findAndCountAll({
      where,
      include: includes,
      order: [[sortField, order], ['createdAt', 'DESC']],
      limit,
      offset,
      distinct: true,
    });
    return { rows: rows.map((r) => serialize(r, currentDay)), meta: buildPaginationMeta({ total: count, page, limit }) };
  }

  /**
   * Pagos aplicados al documento (tarea 14.3): cada aplicación con su pago,
   * incluidas las anuladas (quedan en el historial con status 'void').
   */
  async function paymentsOf(companyId, docId) {
    const rows = await PaymentAllocation.findAll({
      where: { companyId, [`${entity}Id`]: docId },
      include: [
        {
          model: Payment,
          as: 'payment',
          attributes: ['id', 'code', 'direction', 'paymentDate', 'status', 'currencyCode', 'amount', 'reference'],
          include: [{ model: FinancialAccount, as: 'account', attributes: ['id', 'name'] }],
        },
      ],
      order: [
        [{ model: Payment, as: 'payment' }, 'paymentDate', 'ASC'],
        ['createdAt', 'ASC'],
      ],
    });
    return rows
      // Los borradores de pago aún no aplican nada: no se muestran como pagos del documento.
      .filter((a) => a.payment && a.payment.status !== 'draft')
      .map((a) => ({
        id: a.id,
        kind: a.kind,
        withholdingType: a.withholdingType,
        amount: a.amount,
        exchangeRate: a.exchangeRate,
        amountPayment: a.amountPayment,
        status: a.status,
        payment: {
          id: a.payment.id,
          code: a.payment.code,
          paymentDate: a.payment.paymentDate,
          status: a.payment.status,
          currencyCode: a.payment.currencyCode,
          reference: a.payment.reference,
          account: a.payment.account ? { id: a.payment.account.id, name: a.payment.account.name } : null,
        },
      }));
  }

  async function getById(companyId, id) {
    const doc = await findInCompany(Model, companyId, id, { include: includes, notFoundMessage });
    return { ...serialize(doc, await today(companyId)), payments: await paymentsOf(companyId, doc.id) };
  }

  /** Crea el borrador dentro de una transacción existente (lo reutiliza "gasto ya pagado"). */
  async function createIn(companyId, data, actor, transaction) {
    const { baseCurrency } = await currencyService.getBaseCurrency(companyId, transaction);
    const issueDate = data.issueDate ?? (await today(companyId, transaction));
    const values = {
      [partyField]: data[partyField],
      projectId: data.projectId ?? null,
      ...(config.serverLink ? { serverId: data.serverId ?? null } : {}),
      // Solo los fija la generación de cobros recurrentes (la API no los recibe).
      ...(config.recurringLink
        ? { recurringServiceId: data.recurringServiceId ?? null, periodStart: data.periodStart ?? null, periodEnd: data.periodEnd ?? null }
        : {}),
      // Solo lo fija la venta del proyecto (la API no lo recibe).
      ...(config.saleLink ? { projectSaleId: data.projectSaleId ?? null } : {}),
      categoryId: data.categoryId,
      concept: data.concept,
      notes: data.notes ?? null,
      externalInvoiceNumber: data.externalInvoiceNumber ?? null,
      issueDate,
      dueDate: data.dueDate ?? (await defaultDueDate(companyId, issueDate, transaction)),
      currencyCode: data.currencyCode ?? baseCurrency,
      ...computeTotals(data),
    };
    await assertRelations(companyId, values, new Set(Object.keys(values)), transaction);

    const doc = await Model.create({ companyId, ...values, status: 'draft' }, { transaction });
    await audit.record(
      { ...actor, action: `${entity}.created`, entityType: entity, entityId: doc.id, newValues: snapshot(doc) },
      transaction
    );
    return doc;
  }

  /**
   * Crea el borrador y, con `options.issue`, lo emite en la misma transacción
   * ("Guardar y emitir"): si la emisión falla (p. ej. falta la tasa), no queda
   * ningún borrador a medias. El permiso finance.approve lo valida el controlador.
   * data.exchangeRate solo se usa al emitir.
   */
  async function create(companyId, data, actor, { issue: issueNow = false } = {}) {
    const { exchangeRate, ...values } = data;
    return guarded(() =>
      sequelize.transaction(async (transaction) => {
        let doc = await createIn(companyId, values, actor, transaction);
        if (issueNow) doc = await issueIn(companyId, doc.id, { exchangeRate }, actor, transaction);
        return reload(doc, companyId, transaction);
      })
    );
  }

  async function update(companyId, id, data, actor) {
    return guarded(() =>
      sequelize.transaction(async (transaction) => {
        const doc = await lock(companyId, id, transaction);
        const isDraft = doc.status === 'draft';
        if (doc.status === 'void') throw AppError.conflict(`La ${lower} está anulada: no se modifica`);

        const allowed = isDraft ? DRAFT_EDITABLE : ISSUED_EDITABLE;
        const blocked = Object.keys(data).find((f) => data[f] !== undefined && !allowed.includes(f));
        if (blocked) {
          throw AppError.conflict(`La ${lower} ya fue emitida: sus importes, ${partyLabel.toLowerCase()} y fechas no cambian. Anúlala y crea otra.`, [
            { field: blocked, message: 'Documento emitido' },
          ]);
        }

        // Un cobro recurrente es del cliente del contrato y en la moneda del servicio.
        if (doc.recurringServiceId) {
          const fixed = [partyField, 'currencyCode'].find((f) => data[f] !== undefined && data[f] !== doc[f]);
          if (fixed) {
            throw AppError.conflict('Es un cobro de un servicio recurrente: el cliente y la moneda vienen del contrato y del servicio', [
              { field: fixed, message: 'Fijo en un cobro recurrente' },
            ]);
          }
        }

        const before = snapshot(doc);
        const changes = Object.fromEntries(allowed.filter((f) => data[f] !== undefined).map((f) => [f, data[f] ?? null]));
        if (isDraft && ('subtotal' in changes || 'taxAmount' in changes)) {
          Object.assign(changes, computeTotals({ subtotal: changes.subtotal ?? before.subtotal, taxAmount: changes.taxAmount ?? before.taxAmount }));
        }
        for (const field of ['subtotal', 'taxAmount', 'total']) {
          if (field in changes && compareDecimal(changes[field], before[field]) === 0) delete changes[field];
        }
        for (const field of Object.keys(changes)) if (changes[field] === before[field]) delete changes[field];

        if (isDraft) await assertRelations(companyId, { ...before, ...changes }, new Set(Object.keys(changes)), transaction);

        const diff = audit.diffValues(before, { ...before, ...changes }, Object.keys(changes));
        if (diff) {
          await doc.update(changes, { transaction });
          await audit.record({ ...actor, action: `${entity}.updated`, entityType: entity, entityId: doc.id, ...diff }, transaction);
        }
        return reload(doc, companyId, transaction);
      })
    );
  }

  /** Elimina un BORRADOR (los emitidos nunca se borran: se anulan). */
  async function removeDraft(companyId, id, actor) {
    return sequelize.transaction(async (transaction) => {
      const doc = await lock(companyId, id, transaction);
      if (doc.status !== 'draft') throw AppError.conflict(`Solo se eliminan los borradores: una ${lower} emitida se anula, con su motivo`);
      // Documentos (21.2): con soportes vinculados, el borrador no se elimina.
      await require('./document-access.service').assertNoDocuments(`${entity}Id`, doc.id, transaction);
      if (config.beforeRemoveDraft) await config.beforeRemoveDraft(doc, actor, transaction);
      const oldValues = snapshot(doc);
      await doc.destroy({ transaction });
      await audit.record({ ...actor, action: `${entity}.deleted`, entityType: entity, entityId: doc.id, oldValues }, transaction);
    });
  }

  /**
   * Emitir dentro de una transacción existente (lo reutiliza "gasto ya pagado"
   * en 13.4). data: { exchangeRate? }
   */
  async function issueIn(companyId, id, data, actor, transaction) {
    const doc = await lock(companyId, id, transaction);
    if (doc.status !== 'draft') throw AppError.conflict(`La ${lower} ya fue emitida`);

    // Revalidar: el tercero o la categoría pudieron archivarse/desactivarse desde que se creó el borrador.
    await assertRelations(companyId, snapshot(doc), new Set([partyField, ...links, 'categoryId', 'currencyCode']), transaction);

    const { exchangeRate, totalBase, rateSource } = await resolveRate(companyId, {
      currencyCode: doc.currencyCode,
      date: doc.issueDate,
      total: doc.total,
      manualRate: data.exchangeRate,
    });
    const settings = await CompanySetting.findOne({ where: { companyId }, transaction });
    const code = await sequenceService.nextCode(companyId, config.sequence, settings?.[config.prefixSetting] ?? config.defaultPrefix, transaction);

    const before = snapshot(doc);
    const changes = { status: 'issued', code, exchangeRate, totalBase, issuedAt: new Date(), issuedByUserId: actor.userId ?? null };
    await doc.update(changes, { transaction });
    await audit.record(
      {
        ...actor,
        action: `${entity}.issued`,
        entityType: entity,
        entityId: doc.id,
        ...audit.diffValues(before, { ...before, ...changes }, ['status', 'code', 'exchangeRate', 'totalBase']),
        newValues: { status: 'issued', code, exchangeRate, totalBase, rateSource },
      },
      transaction
    );
    return doc;
  }

  async function issue(companyId, id, data, actor) {
    return guarded(() =>
      sequelize.transaction(async (transaction) => reload(await issueIn(companyId, id, data, actor, transaction), companyId, transaction))
    );
  }

  /** Anular dentro de una transacción existente (lo reutiliza cancelar una venta, Fase 32). */
  async function voidIn(companyId, id, data, actor, transaction) {
    const doc = await lock(companyId, id, transaction);
    if (doc.status === 'draft') throw AppError.conflict('Un borrador no se anula: elimínalo');
    if (doc.status === 'void') throw AppError.conflict(`La ${lower} ya está anulada`);
    if (compareDecimal(doc.amountPaid, '0') !== 0) {
      throw AppError.conflict(`Tiene pagos aplicados: anula o reasigna esos pagos antes de anular la ${lower}`);
    }

    const before = snapshot(doc);
    const changes = { status: 'void', voidReason: data.reason, voidedAt: new Date(), voidedByUserId: actor.userId ?? null };
    await doc.update(changes, { transaction });
    await audit.record(
      {
        ...actor,
        action: `${entity}.voided`,
        entityType: entity,
        entityId: doc.id,
        ...audit.diffValues(before, { ...before, ...changes }, ['status', 'voidReason']),
      },
      transaction
    );
    return doc;
  }

  /** Anular: solo emitidos sin pagos aplicados, con motivo. data: { reason } */
  async function voidDocument(companyId, id, data, actor) {
    return sequelize.transaction(async (transaction) => reload(await voidIn(companyId, id, data, actor, transaction), companyId, transaction));
  }

  return { list, getById, create, createIn, update, removeDraft, issue, issueIn, voidIn, voidDocument, present: reload, guarded, serialize, includes };
}

module.exports = { createDocumentService };
