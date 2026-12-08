'use strict';

/**
 * Pagos y su aplicación (Fase 13, tarea 13.4).
 *
 * Un pago es dinero real que ENTRA (incoming: recibo de un cliente) o SALE
 * (outgoing: egreso a un proveedor) de una cuenta financiera, en la moneda
 * de esa cuenta.
 *
 * Ciclo:
 * - BORRADOR (finance.create): se edita y se elimina (finance.update). No
 *   mueve dinero ni toca documentos.
 * - CONFIRMAR (finance.approve): código RC-0001 / CE-0001, tasa a la moneda
 *   base del día del pago (registrada o escrita) y aplicación a los
 *   documentos: baja su saldo y cambia su estado (parcial / pagado).
 * - Lo que no se aplica queda como SALDO A FAVOR y se aplica después a otros
 *   documentos del mismo tercero (finance.approve).
 * - ANULAR (finance.void, con motivo): el pago queda anulado, sus
 *   aplicaciones se reversan (los documentos vuelven a quedar pendientes) y se
 *   crea un MOVIMIENTO COMPENSATORIO con la fecha de la anulación: el saldo de
 *   la cuenta en fechas pasadas no cambia.
 *
 * Aplicaciones:
 * - Solo a documentos EMITIDOS con saldo, del mismo cliente/proveedor.
 * - `amount` va en la moneda del documento. Si el pago está en otra moneda,
 *   se exige la tasa usada (moneda del documento → moneda del pago); queda
 *   guardada. Lo consumido del pago = amount × tasa.
 * - RETENCIÓN (kind = withholding): salda el documento sin dinero (la caja
 *   solo cuenta lo que realmente entró o salió).
 * - Nunca más que el saldo del documento ni más que el monto del pago (lo
 *   valida el servidor y lo garantiza la base).
 *
 * Fecha del pago: no futura ni anterior a la fecha del saldo inicial de la
 * cuenta. Cuenta activa. Todo en una transacción con bloqueo de filas (los
 * documentos se bloquean en orden para evitar bloqueos cruzados) y auditoría.
 */
const { Op, UniqueConstraintError } = require('sequelize');
const AppError = require('../utils/AppError');
const {
  sequelize, Client, Vendor, FinancialAccount, PaymentMethod, Payment, PaymentAllocation, Receivable, Payable, User,
} = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { addDecimal, compareDecimal, multiplyDecimal, normalizeDecimal, subtractDecimal } = require('../utils/decimal');
const { OPEN_DOCUMENT_STATUSES, PAYMENT_PREFIXES, PAYMENT_SEQUENCES } = require('../constants/finance');
const sequenceService = require('./sequence.service');
const audit = require('./audit.service');
const payableService = require('./payable.service');
const { today, resolveRate, invalid } = require('./finance-document.helpers');

/** Lo que cambia según la dirección del pago. */
const SIDES = {
  incoming: {
    partyField: 'clientId', PartyModel: Client, partyLabel: 'El cliente',
    DocModel: Receivable, docField: 'receivableId', docAs: 'receivable', docLabel: 'cuenta por cobrar',
  },
  outgoing: {
    partyField: 'vendorId', PartyModel: Vendor, partyLabel: 'El proveedor',
    DocModel: Payable, docField: 'payableId', docAs: 'payable', docLabel: 'cuenta por pagar',
  },
};
const opposite = { incoming: 'outgoing', outgoing: 'incoming' };

const HEADER_FIELDS = ['financialAccountId', 'paymentDate', 'amount', 'paymentMethodId', 'reference', 'notes'];
const SNAPSHOT_FIELDS = [
  'code', 'direction', 'kind', 'clientId', 'vendorId', ...HEADER_FIELDS, 'currencyCode', 'amountAllocated', 'exchangeRate', 'amountBase', 'status', 'voidReason',
];
const SORT_FIELDS = { paymentDate: 'paymentDate', amount: 'amount', code: 'code', createdAt: 'createdAt' };

const userAttributes = ['id', 'fullName'];
const docAttributes = ['id', 'code', 'concept', 'currencyCode', 'total', 'amountPaid', 'status'];
const listIncludes = [
  { model: Client, as: 'client', attributes: ['id', 'name'] },
  { model: Vendor, as: 'vendor', attributes: ['id', 'name'] },
  { model: FinancialAccount, as: 'account', attributes: ['id', 'name', 'type', 'currencyCode'] },
  { model: PaymentMethod, as: 'paymentMethod', attributes: ['id', 'name'] },
];
const detailIncludes = [
  ...listIncludes,
  {
    model: PaymentAllocation,
    as: 'allocations',
    separate: true,
    order: [['createdAt', 'ASC']],
    include: [
      { model: Receivable, as: 'receivable', attributes: docAttributes },
      { model: Payable, as: 'payable', attributes: docAttributes },
    ],
  },
  { model: Payment, as: 'reverses', attributes: ['id', 'code', 'paymentDate'] },
  { model: Payment, as: 'reversal', attributes: ['id', 'paymentDate', 'amount'] },
  { model: User, as: 'createdBy', attributes: userAttributes, paranoid: false },
  { model: User, as: 'confirmedBy', attributes: userAttributes, paranoid: false },
  { model: User, as: 'voidedBy', attributes: userAttributes, paranoid: false },
];

const ref = (row) => (row ? { id: row.id, name: row.name } : null);
const user = (row) => (row ? { id: row.id, fullName: row.fullName } : null);

function serializeAllocation(a) {
  const doc = a.receivable ?? a.payable;
  return {
    id: a.id,
    kind: a.kind,
    withholdingType: a.withholdingType,
    amount: a.amount,
    exchangeRate: a.exchangeRate,
    amountPayment: a.amountPayment,
    status: a.status,
    document: doc
      ? { id: doc.id, type: a.receivableId ? 'receivable' : 'payable', code: doc.code, concept: doc.concept, currencyCode: doc.currencyCode, total: doc.total, balance: subtractDecimal(doc.total, doc.amountPaid), status: doc.status }
      : null,
    createdAt: a.createdAt,
  };
}

function serialize(p) {
  const isLivePayment = p.kind === 'payment' && p.status === 'confirmed';
  return {
    id: p.id,
    code: p.code,
    direction: p.direction,
    kind: p.kind,
    status: p.status,
    client: ref(p.client),
    vendor: ref(p.vendor),
    account: p.account ? { id: p.account.id, name: p.account.name, type: p.account.type, currencyCode: p.account.currencyCode } : null,
    paymentMethod: ref(p.paymentMethod),
    paymentDate: p.paymentDate,
    currencyCode: p.currencyCode,
    amount: p.amount,
    amountAllocated: p.amountAllocated,
    /** Saldo a favor: lo confirmado que todavía no se ha aplicado a documentos. */
    unapplied: isLivePayment ? subtractDecimal(p.amount, p.amountAllocated) : '0.00',
    exchangeRate: p.exchangeRate,
    amountBase: p.amountBase,
    reference: p.reference,
    notes: p.notes,
    ...(p.allocations ? { allocations: p.allocations.map(serializeAllocation) } : {}),
    ...(p.reverses !== undefined ? { reverses: p.reverses ? { id: p.reverses.id, code: p.reverses.code, paymentDate: p.reverses.paymentDate } : null } : {}),
    ...(p.reversal !== undefined ? { reversal: p.reversal ? { id: p.reversal.id, paymentDate: p.reversal.paymentDate, amount: p.reversal.amount } : null } : {}),
    ...(p.createdBy !== undefined ? { createdBy: user(p.createdBy), confirmedBy: user(p.confirmedBy), voidedBy: user(p.voidedBy) } : {}),
    confirmedAt: p.confirmedAt,
    voidedAt: p.voidedAt,
    voidReason: p.voidReason,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

const snapshot = (p) => Object.fromEntries(SNAPSHOT_FIELDS.map((f) => [f, p[f] ?? null]));
const allocationSnapshot = (rows) =>
  rows.map((r) => ({ documentId: r.receivableId ?? r.payableId, kind: r.kind, withholdingType: r.withholdingType ?? null, amount: r.amount, exchangeRate: r.exchangeRate, amountPayment: r.amountPayment }));

/** Estado del documento según lo aplicado. */
function documentStatus(doc) {
  if (compareDecimal(doc.amountPaid, '0') === 0) return 'issued';
  return compareDecimal(doc.amountPaid, doc.total) === 0 ? 'paid' : 'partially_paid';
}

/**
 * Traduce el choque del código del pago. Otros índices únicos (p. ej. la factura
 * del proveedor repetida en "gasto ya pagado") siguen su camino para que los
 * traduzca su propio servicio.
 */
function guarded(work) {
  return work().catch((error) => {
    const onPaymentCode =
      error instanceof UniqueConstraintError &&
      Object.keys(error.fields ?? {}).some((field) => field.includes('payments_company_code_unique') || field === 'code');
    if (onPaymentCode) throw AppError.conflict('El consecutivo del pago ya existe: inténtalo de nuevo');
    throw error;
  });
}

/* --------------------------- validaciones --------------------------- */

/** Tercero, cuenta, método y fecha. Devuelve la cuenta (su moneda es la del pago). */
async function assertHeader(companyId, direction, values, transaction) {
  const side = SIDES[direction];
  const party = await side.PartyModel.findOne({ where: tenantWhere(companyId, { id: values[side.partyField] }), transaction });
  // Un tercero archivado puede seguir pagando o cobrando lo que quedó pendiente.
  if (!party) throw invalid(side.partyField, `${side.partyLabel} no existe en la empresa`);

  const account = await FinancialAccount.findOne({ where: tenantWhere(companyId, { id: values.financialAccountId }), transaction });
  if (!account) throw invalid('financialAccountId', 'La cuenta no existe en la empresa');
  if (!account.isActive) throw invalid('financialAccountId', 'La cuenta está desactivada');

  if (values.paymentMethodId) {
    const method = await PaymentMethod.findOne({ where: tenantWhere(companyId, { id: values.paymentMethodId }), transaction });
    if (!method) throw invalid('paymentMethodId', 'El método de pago no existe en la empresa');
    if (!method.isActive) throw invalid('paymentMethodId', 'El método de pago está inactivo');
  }

  if (values.paymentDate > (await today(companyId, transaction))) throw invalid('paymentDate', 'La fecha del pago no puede ser futura');
  if (values.paymentDate < account.openingDate) {
    throw invalid('paymentDate', `La fecha del pago es anterior al saldo inicial de la cuenta (${account.openingDate})`);
  }
  return account;
}

/**
 * Valida y calcula las aplicaciones de un pago.
 * @param items [{ documentId, kind, withholdingType, amount, exchangeRate }]
 * @param options.lock  bloquear los documentos (al confirmar o aplicar)
 * @param options.alreadyAllocated  lo ya aplicado con dinero del pago
 * @returns {{ rows, documents: Map, cashTotal }}
 */
async function buildAllocations(companyId, payment, items, transaction, { lock = false, alreadyAllocated = '0' } = {}) {
  const side = SIDES[payment.direction];
  const field = (i, name) => `allocations[${i}].${name}`;

  const seen = new Set();
  items.forEach((item, i) => {
    const key = `${item.documentId}:${item.kind ?? 'cash'}:${item.withholdingType ?? ''}`;
    if (seen.has(key)) throw invalid(field(i, 'documentId'), 'Ese documento ya está en la lista con el mismo tipo de aplicación');
    seen.add(key);
  });

  // Bloquear en orden de id para que dos pagos simultáneos no se bloqueen entre sí.
  const ids = [...new Set(items.map((item) => item.documentId))].sort();
  const docs = await side.DocModel.findAll({
    where: tenantWhere(companyId, { id: ids }),
    order: [['id', 'ASC']],
    ...(lock ? { lock: transaction.LOCK.UPDATE } : {}),
    transaction,
  });
  const documents = new Map(docs.map((d) => [d.id, d]));
  const pendingByDoc = new Map();

  let cashTotal = normalizeDecimal(alreadyAllocated, 2);
  const rows = items.map((item, i) => {
    const doc = documents.get(item.documentId);
    if (!doc) throw invalid(field(i, 'documentId'), `La ${side.docLabel} no existe en la empresa`);
    if (doc[side.partyField] !== payment[side.partyField]) throw invalid(field(i, 'documentId'), `La ${side.docLabel} ${doc.code ?? ''} es de otro tercero`.replace('  ', ' '));
    if (!OPEN_DOCUMENT_STATUSES.includes(doc.status)) {
      throw invalid(field(i, 'documentId'), doc.status === 'draft' ? `La ${side.docLabel} está en borrador: emítela primero` : `La ${side.docLabel} ${doc.code} no tiene saldo pendiente`);
    }

    const kind = item.kind ?? 'cash';
    const amount = normalizeDecimal(item.amount, 2);
    let exchangeRate = '1.000000';
    if (doc.currencyCode === payment.currencyCode) {
      if (item.exchangeRate && compareDecimal(item.exchangeRate, '1', 6) !== 0) {
        throw invalid(field(i, 'exchangeRate'), 'El documento y el pago están en la misma moneda: la tasa es 1');
      }
    } else if (kind === 'cash') {
      if (!item.exchangeRate) {
        throw invalid(field(i, 'exchangeRate'), `El documento está en ${doc.currencyCode} y el pago en ${payment.currencyCode}: escribe la tasa usada`);
      }
      exchangeRate = normalizeDecimal(item.exchangeRate, 6);
    } else if (item.exchangeRate) {
      exchangeRate = normalizeDecimal(item.exchangeRate, 6);
    }
    const amountPayment = kind === 'cash' ? multiplyDecimal(amount, exchangeRate) : '0.00';
    if (kind === 'cash' && compareDecimal(amountPayment, '0') <= 0) throw invalid(field(i, 'amount'), 'El valor aplicado es demasiado pequeño');

    const pending = pendingByDoc.get(doc.id) ?? subtractDecimal(doc.total, doc.amountPaid);
    if (compareDecimal(amount, pending) > 0) {
      throw invalid(field(i, 'amount'), `Supera el saldo de ${doc.code} (${pending} ${doc.currencyCode})`);
    }
    pendingByDoc.set(doc.id, subtractDecimal(pending, amount));
    cashTotal = addDecimal(cashTotal, amountPayment);

    return {
      companyId,
      [side.docField]: doc.id,
      kind,
      withholdingType: kind === 'withholding' ? item.withholdingType : null,
      amount,
      exchangeRate,
      amountPayment,
      status: 'active',
    };
  });

  if (compareDecimal(cashTotal, payment.amount) > 0) {
    throw invalid('allocations', `Lo aplicado (${cashTotal} ${payment.currencyCode}) supera el monto disponible del pago (${payment.amount})`);
  }
  return { rows, documents, cashTotal };
}

/** Suma (sign = 1) o reversa (sign = -1) las aplicaciones en los documentos ya bloqueados. */
async function applyToDocuments(rows, documents, sign, transaction) {
  const deltas = new Map();
  for (const row of rows) {
    const id = row.receivableId ?? row.payableId;
    deltas.set(id, addDecimal(deltas.get(id) ?? '0', row.amount));
  }
  for (const [id, delta] of deltas) {
    const doc = documents.get(id);
    const amountPaid = sign > 0 ? addDecimal(doc.amountPaid, delta) : subtractDecimal(doc.amountPaid, delta);
    doc.amountPaid = amountPaid;
    await doc.update({ amountPaid, status: documentStatus(doc) }, { transaction });
  }
}

const normalizeItems = (items) =>
  items.map((item) => ({
    documentId: item.documentId,
    kind: item.kind ?? 'cash',
    withholdingType: item.withholdingType ?? null,
    amount: item.amount,
    exchangeRate: item.exchangeRate ?? null,
  }));

const itemsFromRows = (rows) =>
  rows.map((r) => ({ documentId: r.receivableId ?? r.payableId, kind: r.kind, withholdingType: r.withholdingType, amount: r.amount, exchangeRate: r.exchangeRate }));

async function lockPayment(companyId, id, transaction) {
  return findInCompany(Payment, companyId, id, { lock: transaction.LOCK.UPDATE, transaction, notFoundMessage: 'Pago no encontrado' });
}

async function present(payment, transaction) {
  await payment.reload({ include: detailIncludes, transaction });
  return serialize(payment);
}

/* ------------------------------ consultas ------------------------------ */

async function list(companyId, filters) {
  const { page, limit, offset } = getPagination(filters);
  const where = tenantWhere(companyId);
  if (filters.direction) where.direction = filters.direction;
  if (filters.status) where.status = filters.status;
  where.kind = filters.includeReversals ? ['payment', 'reversal'] : 'payment';
  for (const f of ['clientId', 'vendorId', 'financialAccountId']) if (filters[f]) where[f] = filters[f];
  if (filters.dateFrom || filters.dateTo) {
    where.paymentDate = { ...(filters.dateFrom ? { [Op.gte]: filters.dateFrom } : {}), ...(filters.dateTo ? { [Op.lte]: filters.dateTo } : {}) };
  }
  if (filters.withUnapplied) {
    Object.assign(where, { status: 'confirmed', kind: 'payment', amount: { [Op.gt]: sequelize.col('amount_allocated') } });
  }
  if (filters.search) {
    const term = `%${filters.search}%`;
    where[Op.or] = [{ code: { [Op.like]: term } }, { reference: { [Op.like]: term } }, { notes: { [Op.like]: term } }];
  }
  const sortField = SORT_FIELDS[filters.sort] ?? 'paymentDate';
  const order = filters.order === 'asc' ? 'ASC' : 'DESC';

  const { rows, count } = await Payment.findAndCountAll({
    where,
    include: listIncludes,
    order: [[sortField, order], ['createdAt', 'DESC']],
    limit,
    offset,
    distinct: true,
  });
  return { rows: rows.map(serialize), meta: buildPaginationMeta({ total: count, page, limit }) };
}

async function getById(companyId, id) {
  return serialize(await findInCompany(Payment, companyId, id, { include: detailIncludes, notFoundMessage: 'Pago no encontrado' }));
}

/* ------------------------------ borradores ------------------------------ */

async function createIn(companyId, data, actor, transaction) {
  const side = SIDES[data.direction];
  const values = {
    direction: data.direction,
    [side.partyField]: data[side.partyField],
    financialAccountId: data.financialAccountId,
    paymentDate: data.paymentDate ?? (await today(companyId, transaction)),
    amount: normalizeDecimal(data.amount, 2),
    paymentMethodId: data.paymentMethodId ?? null,
    reference: data.reference ?? null,
    notes: data.notes ?? null,
  };
  const account = await assertHeader(companyId, data.direction, values, transaction);
  values.currencyCode = account.currencyCode;

  const items = normalizeItems(data.allocations ?? []);
  const { rows } = await buildAllocations(companyId, values, items, transaction);

  const payment = await Payment.create({ companyId, ...values, kind: 'payment', status: 'draft', createdByUserId: actor.userId ?? null }, { transaction });
  await PaymentAllocation.bulkCreate(rows.map((r) => ({ ...r, paymentId: payment.id })), { transaction });
  await audit.record(
    {
      ...actor,
      action: 'payment.created',
      entityType: 'payment',
      entityId: payment.id,
      newValues: { ...snapshot(payment), allocations: allocationSnapshot(rows) },
    },
    transaction
  );
  return payment;
}

/**
 * Registra el borrador y, con `options.confirm`, lo confirma en la misma
 * transacción ("Guardar y confirmar"): si la confirmación falla (p. ej. falta
 * la tasa a la moneda base), no queda ningún borrador a medias. El permiso
 * finance.approve lo valida el controlador. data.exchangeRate solo se usa al confirmar.
 */
async function create(companyId, data, actor, { confirm: confirmNow = false } = {}) {
  const { exchangeRate, ...values } = data;
  return guarded(() =>
    sequelize.transaction(async (transaction) => {
      let payment = await createIn(companyId, values, actor, transaction);
      if (confirmNow) payment = await confirmIn(companyId, payment.id, { exchangeRate }, actor, transaction);
      return present(payment, transaction);
    })
  );
}

/** Edita un borrador. Si llegan `allocations`, reemplazan a las anteriores. */
async function update(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const payment = await lockPayment(companyId, id, transaction);
    if (payment.status !== 'draft') {
      throw AppError.conflict('El pago ya fue confirmado: no se modifica. Para corregirlo, anúlalo y registra otro.');
    }
    const side = SIDES[payment.direction];
    const before = snapshot(payment);
    const editable = [side.partyField, ...HEADER_FIELDS];
    const changes = Object.fromEntries(editable.filter((f) => data[f] !== undefined).map((f) => [f, data[f] ?? null]));
    if ('amount' in changes) changes.amount = normalizeDecimal(changes.amount, 2);

    const merged = { ...payment.get({ plain: true }), ...changes };
    const account = await assertHeader(companyId, payment.direction, merged, transaction);
    changes.currencyCode = account.currencyCode;
    merged.currencyCode = account.currencyCode;

    const currentRows = await PaymentAllocation.findAll({ where: { paymentId: payment.id }, transaction });
    const items = data.allocations ? normalizeItems(data.allocations) : itemsFromRows(currentRows);
    const { rows } = await buildAllocations(companyId, merged, items, transaction);

    for (const f of Object.keys(changes)) {
      if (f === 'amount' ? compareDecimal(changes[f], before[f]) === 0 : changes[f] === before[f]) delete changes[f];
    }
    const diff = audit.diffValues(before, { ...before, ...changes }, Object.keys(changes)) ?? { oldValues: {}, newValues: {} };
    if (data.allocations) {
      diff.oldValues.allocations = allocationSnapshot(currentRows);
      diff.newValues.allocations = allocationSnapshot(rows);
    }
    if (Object.keys(changes).length || data.allocations) {
      await payment.update(changes, { transaction });
      // Los borradores no han movido dinero: sus aplicaciones se pueden reemplazar.
      await PaymentAllocation.destroy({ where: { paymentId: payment.id }, transaction });
      await PaymentAllocation.bulkCreate(rows.map((r) => ({ ...r, paymentId: payment.id })), { transaction });
      await audit.record({ ...actor, action: 'payment.updated', entityType: 'payment', entityId: payment.id, ...diff }, transaction);
    }
    return present(payment, transaction);
  });
}

async function removeDraft(companyId, id, actor) {
  return sequelize.transaction(async (transaction) => {
    const payment = await lockPayment(companyId, id, transaction);
    if (payment.status !== 'draft') throw AppError.conflict('Solo se eliminan los borradores: un pago confirmado se anula, con su motivo');
    // Documentos (21.2): con soportes vinculados, el borrador no se elimina.
    await require('./document-access.service').assertNoDocuments('paymentId', payment.id, transaction);
    const rows = await PaymentAllocation.findAll({ where: { paymentId: payment.id }, transaction });
    const oldValues = { ...snapshot(payment), allocations: allocationSnapshot(rows) };
    await PaymentAllocation.destroy({ where: { paymentId: payment.id }, transaction });
    await payment.destroy({ transaction });
    await audit.record({ ...actor, action: 'payment.deleted', entityType: 'payment', entityId: payment.id, oldValues }, transaction);
  });
}

/* ------------------------------ confirmación ------------------------------ */

/** data: { exchangeRate? } (moneda del pago → moneda base). */
async function confirmIn(companyId, id, data, actor, transaction) {
  const payment = await lockPayment(companyId, id, transaction);
  if (payment.status !== 'draft') throw AppError.conflict('El pago ya fue confirmado');

  // Revalidar: la cuenta pudo desactivarse o los documentos recibir otros pagos desde el borrador.
  await assertHeader(companyId, payment.direction, payment, transaction);
  const rows = await PaymentAllocation.findAll({ where: { paymentId: payment.id }, transaction });
  const { documents, cashTotal } = await buildAllocations(companyId, payment, itemsFromRows(rows), transaction, { lock: true });

  const { exchangeRate, totalBase: amountBase, rateSource } = await resolveRate(companyId, {
    currencyCode: payment.currencyCode,
    date: payment.paymentDate,
    total: payment.amount,
    manualRate: data.exchangeRate,
  });
  const code = await sequenceService.nextCode(companyId, PAYMENT_SEQUENCES[payment.direction], PAYMENT_PREFIXES[payment.direction], transaction);

  await applyToDocuments(rows, documents, 1, transaction);
  const before = snapshot(payment);
  const changes = { status: 'confirmed', code, exchangeRate, amountBase, amountAllocated: cashTotal, confirmedAt: new Date(), confirmedByUserId: actor.userId ?? null };
  await payment.update(changes, { transaction });
  await audit.record(
    {
      ...actor,
      action: 'payment.confirmed',
      entityType: 'payment',
      entityId: payment.id,
      oldValues: { status: before.status },
      newValues: { status: 'confirmed', code, exchangeRate, amountBase, amountAllocated: cashTotal, rateSource, allocations: allocationSnapshot(rows) },
    },
    transaction
  );
  return payment;
}

async function confirm(companyId, id, data, actor) {
  return guarded(() => sequelize.transaction(async (transaction) => present(await confirmIn(companyId, id, data, actor, transaction), transaction)));
}

/** Aplica el saldo a favor de un pago confirmado a otros documentos. data: { allocations } */
async function allocate(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const payment = await lockPayment(companyId, id, transaction);
    if (payment.kind !== 'payment' || payment.status !== 'confirmed') {
      throw AppError.conflict(payment.status === 'draft' ? 'El pago está en borrador: edítalo y confírmalo' : 'El pago está anulado');
    }
    const items = normalizeItems(data.allocations);
    const { rows, documents, cashTotal } = await buildAllocations(companyId, payment, items, transaction, {
      lock: true,
      alreadyAllocated: payment.amountAllocated,
    });
    const created = await PaymentAllocation.bulkCreate(rows.map((r) => ({ ...r, paymentId: payment.id })), { transaction });
    await applyToDocuments(created, documents, 1, transaction);
    const before = payment.amountAllocated;
    await payment.update({ amountAllocated: cashTotal }, { transaction });
    await audit.record(
      {
        ...actor,
        action: 'payment.allocated',
        entityType: 'payment',
        entityId: payment.id,
        oldValues: { amountAllocated: before },
        newValues: { amountAllocated: cashTotal, allocations: allocationSnapshot(rows) },
      },
      transaction
    );
    return present(payment, transaction);
  });
}

/* ------------------------------ anulación ------------------------------ */

/** data: { reason } */
async function voidPayment(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const payment = await lockPayment(companyId, id, transaction);
    if (payment.kind === 'reversal') throw AppError.conflict('Un movimiento compensatorio no se anula');
    if (payment.status === 'draft') throw AppError.conflict('Un borrador no se anula: elimínalo');
    if (payment.status === 'void') throw AppError.conflict('El pago ya está anulado');

    const side = SIDES[payment.direction];
    const rows = await PaymentAllocation.findAll({ where: { paymentId: payment.id, status: 'active' }, transaction });
    const ids = [...new Set(rows.map((r) => r[side.docField]))].sort();
    const docs = await side.DocModel.findAll({ where: { id: ids }, order: [['id', 'ASC']], lock: transaction.LOCK.UPDATE, transaction });
    await applyToDocuments(rows, new Map(docs.map((d) => [d.id, d])), -1, transaction);
    await PaymentAllocation.update({ status: 'void' }, { where: { paymentId: payment.id, status: 'active' }, transaction });

    const voidDate = await today(companyId, transaction);
    const before = snapshot(payment);
    await payment.update({ status: 'void', voidReason: data.reason, voidedAt: new Date(), voidedByUserId: actor.userId ?? null }, { transaction });

    // Movimiento compensatorio: misma cuenta, monto y tasa, dirección contraria, fecha de hoy.
    const reversal = await Payment.create(
      {
        companyId,
        direction: opposite[payment.direction],
        kind: 'reversal',
        reversesPaymentId: payment.id,
        [side.partyField]: payment[side.partyField],
        financialAccountId: payment.financialAccountId,
        currencyCode: payment.currencyCode,
        paymentDate: voidDate,
        amount: payment.amount,
        amountAllocated: '0',
        exchangeRate: payment.exchangeRate,
        amountBase: payment.amountBase,
        reference: payment.code,
        notes: `Anulación de ${payment.code}: ${data.reason}`.slice(0, 1000),
        status: 'confirmed',
        createdByUserId: actor.userId ?? null,
        confirmedAt: new Date(),
        confirmedByUserId: actor.userId ?? null,
      },
      { transaction }
    );
    await audit.record(
      {
        ...actor,
        action: 'payment.voided',
        entityType: 'payment',
        entityId: payment.id,
        oldValues: { status: before.status },
        newValues: { status: 'void', voidReason: data.reason, reversalId: reversal.id, reversalDate: voidDate, allocationsReversed: allocationSnapshot(rows) },
      },
      transaction
    );
    return present(payment, transaction);
  });
}

/* --------------------------- gasto ya pagado --------------------------- */

/**
 * Registra en un solo paso una cuenta por pagar emitida y su egreso
 * confirmado (p. ej. la factura del VPS pagada con la tarjeta).
 * data: campos de la cuenta por pagar + exchangeRate? (de la cuenta por pagar)
 *       + payment: { financialAccountId, paymentDate?, paymentMethodId?, reference?,
 *                    allocationRate? (moneda del documento → de la cuenta), exchangeRate? (→ base) }
 */
async function recordPaidExpense(companyId, data, actor) {
  const { payment: paymentData, exchangeRate, ...payableData } = data;
  return payableService.guarded(() =>
    guarded(() =>
      sequelize.transaction(async (transaction) => {
        const draft = await payableService.createIn(companyId, payableData, actor, transaction);
        const payable = await payableService.issueIn(companyId, draft.id, { exchangeRate }, actor, transaction);

        const account = await FinancialAccount.findOne({ where: tenantWhere(companyId, { id: paymentData.financialAccountId }), transaction });
        if (!account) throw invalid('payment.financialAccountId', 'La cuenta no existe en la empresa');
        let rate = '1.000000';
        if (account.currencyCode !== payable.currencyCode) {
          if (!paymentData.allocationRate) {
            throw invalid('payment.allocationRate', `La cuenta por pagar está en ${payable.currencyCode} y la cuenta en ${account.currencyCode}: escribe la tasa usada`);
          }
          rate = normalizeDecimal(paymentData.allocationRate, 6);
        }
        const created = await createIn(
          companyId,
          {
            direction: 'outgoing',
            vendorId: payable.vendorId,
            financialAccountId: account.id,
            paymentDate: paymentData.paymentDate ?? payable.issueDate,
            amount: multiplyDecimal(payable.total, rate),
            paymentMethodId: paymentData.paymentMethodId,
            reference: paymentData.reference ?? payable.externalInvoiceNumber,
            notes: paymentData.notes,
            allocations: [{ documentId: payable.id, kind: 'cash', amount: payable.total, exchangeRate: rate === '1.000000' ? null : rate }],
          },
          actor,
          transaction
        );
        const payment = await confirmIn(companyId, created.id, { exchangeRate: paymentData.exchangeRate }, actor, transaction);
        return {
          payable: await payableService.present(payable, companyId, transaction),
          payment: await present(payment, transaction),
        };
      })
    )
  );
}

module.exports = {
  list, getById, create, update, removeDraft, confirm, allocate, voidPayment, recordPaidExpense,
};
