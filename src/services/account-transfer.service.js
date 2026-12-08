'use strict';

/**
 * Traslados entre cuentas financieras (Fase 13, tarea 13.5).
 *
 * Reglas:
 * - Mueven dinero propio (banco → caja, billetera en USD → banco en COP): no
 *   son ingreso ni gasto, así que no entran en el resumen de utilidad ni en el
 *   flujo de caja con terceros; sí cambian el saldo de cada cuenta.
 * - Se registran confirmados (finance.approve) con código TR-0001.
 * - Cuentas distintas, de la empresa y activas. Fecha no futura ni anterior al
 *   saldo inicial de ninguna de las dos.
 * - Misma moneda: entra lo mismo que sale (tasa 1). Distinta moneda: se
 *   escriben ambos montos (lo que salió y lo que llegó) y se guarda la tasa
 *   implícita (destino ÷ origen).
 * - ANULAR (finance.void, con motivo) no borra: crea el movimiento
 *   compensatorio (cuentas invertidas, mismos montos) con la fecha de la
 *   anulación; los saldos de fechas pasadas no cambian.
 * - Todo queda en auditoría, en la misma transacción.
 */
const { Op, UniqueConstraintError } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, AccountTransfer, FinancialAccount, User } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { compareDecimal, divideDecimal, normalizeDecimal } = require('../utils/decimal');
const sequenceService = require('./sequence.service');
const audit = require('./audit.service');
const { today, invalid } = require('./finance-document.helpers');

const TRANSFER_SEQUENCE = 'account_transfer';
const TRANSFER_PREFIX = 'TR-';

const accountAttributes = ['id', 'name', 'type', 'currencyCode'];
const userAttributes = ['id', 'fullName'];
const includes = [
  { model: FinancialAccount, as: 'fromAccount', attributes: accountAttributes },
  { model: FinancialAccount, as: 'toAccount', attributes: accountAttributes },
  { model: AccountTransfer, as: 'reverses', attributes: ['id', 'code', 'transferDate'] },
  { model: AccountTransfer, as: 'reversal', attributes: ['id', 'transferDate'] },
  { model: User, as: 'createdBy', attributes: userAttributes, paranoid: false },
  { model: User, as: 'voidedBy', attributes: userAttributes, paranoid: false },
];

const account = (a) => (a ? { id: a.id, name: a.name, type: a.type, currencyCode: a.currencyCode } : null);

function serialize(t) {
  return {
    id: t.id,
    code: t.code,
    kind: t.kind,
    status: t.status,
    fromAccount: account(t.fromAccount),
    toAccount: account(t.toAccount),
    transferDate: t.transferDate,
    amountFrom: t.amountFrom,
    amountTo: t.amountTo,
    exchangeRate: t.exchangeRate,
    reference: t.reference,
    notes: t.notes,
    reverses: t.reverses ? { id: t.reverses.id, code: t.reverses.code, transferDate: t.reverses.transferDate } : null,
    reversal: t.reversal ? { id: t.reversal.id, transferDate: t.reversal.transferDate } : null,
    createdBy: t.createdBy ? { id: t.createdBy.id, fullName: t.createdBy.fullName } : null,
    voidedBy: t.voidedBy ? { id: t.voidedBy.id, fullName: t.voidedBy.fullName } : null,
    voidedAt: t.voidedAt,
    voidReason: t.voidReason,
    createdAt: t.createdAt,
  };
}

const SNAPSHOT_FIELDS = ['code', 'fromAccountId', 'toAccountId', 'transferDate', 'amountFrom', 'amountTo', 'exchangeRate', 'reference', 'notes', 'status'];
const snapshot = (t) => Object.fromEntries(SNAPSHOT_FIELDS.map((f) => [f, t[f] ?? null]));

async function present(transfer, transaction) {
  await transfer.reload({ include: includes, transaction });
  return serialize(transfer);
}

async function list(companyId, filters) {
  const { page, limit, offset } = getPagination(filters);
  const where = tenantWhere(companyId, { kind: filters.includeReversals ? ['transfer', 'reversal'] : 'transfer' });
  if (filters.status) where.status = filters.status;
  if (filters.accountId) where[Op.and] = [{ [Op.or]: [{ fromAccountId: filters.accountId }, { toAccountId: filters.accountId }] }];
  if (filters.dateFrom || filters.dateTo) {
    where.transferDate = { ...(filters.dateFrom ? { [Op.gte]: filters.dateFrom } : {}), ...(filters.dateTo ? { [Op.lte]: filters.dateTo } : {}) };
  }
  const { rows, count } = await AccountTransfer.findAndCountAll({
    where,
    include: includes,
    order: [['transferDate', filters.order === 'asc' ? 'ASC' : 'DESC'], ['createdAt', 'DESC']],
    limit,
    offset,
    distinct: true,
  });
  return { rows: rows.map(serialize), meta: buildPaginationMeta({ total: count, page, limit }) };
}

async function getById(companyId, id) {
  return serialize(await findInCompany(AccountTransfer, companyId, id, { include: includes, notFoundMessage: 'Traslado no encontrado' }));
}

/** data: { fromAccountId, toAccountId, amountFrom, amountTo?, transferDate?, reference?, notes? } */
async function create(companyId, data, actor) {
  try {
    return await sequelize.transaction(async (transaction) => {
      if (data.fromAccountId === data.toAccountId) throw invalid('toAccountId', 'La cuenta destino debe ser distinta de la de origen');
      const accounts = await FinancialAccount.findAll({
        where: tenantWhere(companyId, { id: [data.fromAccountId, data.toAccountId] }),
        transaction,
      });
      const from = accounts.find((a) => a.id === data.fromAccountId);
      const to = accounts.find((a) => a.id === data.toAccountId);
      for (const [field, acc] of [['fromAccountId', from], ['toAccountId', to]]) {
        if (!acc) throw invalid(field, 'La cuenta no existe en la empresa');
        if (!acc.isActive) throw invalid(field, `La cuenta ${acc.name} está desactivada`);
      }

      const transferDate = data.transferDate ?? (await today(companyId, transaction));
      if (transferDate > (await today(companyId, transaction))) throw invalid('transferDate', 'La fecha del traslado no puede ser futura');
      for (const acc of [from, to]) {
        if (transferDate < acc.openingDate) {
          throw invalid('transferDate', `La fecha es anterior al saldo inicial de ${acc.name} (${acc.openingDate})`);
        }
      }

      const amountFrom = normalizeDecimal(data.amountFrom, 2);
      let amountTo = amountFrom;
      let exchangeRate = '1.000000';
      if (from.currencyCode === to.currencyCode) {
        if (data.amountTo && compareDecimal(data.amountTo, amountFrom) !== 0) {
          throw invalid('amountTo', 'Las dos cuentas están en la misma moneda: llega lo mismo que sale');
        }
      } else {
        if (!data.amountTo) {
          throw invalid('amountTo', `Las cuentas están en ${from.currencyCode} y ${to.currencyCode}: escribe cuánto llegó a la cuenta destino`);
        }
        amountTo = normalizeDecimal(data.amountTo, 2);
        exchangeRate = divideDecimal(amountTo, amountFrom);
        if (compareDecimal(exchangeRate, '0', 6) <= 0) throw invalid('amountTo', 'El monto recibido es demasiado pequeño');
      }

      const code = await sequenceService.nextCode(companyId, TRANSFER_SEQUENCE, TRANSFER_PREFIX, transaction);
      const transfer = await AccountTransfer.create(
        {
          companyId,
          code,
          kind: 'transfer',
          fromAccountId: from.id,
          toAccountId: to.id,
          transferDate,
          amountFrom,
          amountTo,
          exchangeRate,
          reference: data.reference ?? null,
          notes: data.notes ?? null,
          status: 'confirmed',
          createdByUserId: actor.userId ?? null,
        },
        { transaction }
      );
      await audit.record(
        { ...actor, action: 'account_transfer.created', entityType: 'account_transfer', entityId: transfer.id, newValues: snapshot(transfer) },
        transaction
      );
      return present(transfer, transaction);
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw AppError.conflict('El consecutivo del traslado ya existe: inténtalo de nuevo');
    throw error;
  }
}

/** data: { reason } */
async function voidTransfer(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const transfer = await findInCompany(AccountTransfer, companyId, id, { lock: transaction.LOCK.UPDATE, transaction, notFoundMessage: 'Traslado no encontrado' });
    if (transfer.kind === 'reversal') throw AppError.conflict('Un movimiento compensatorio no se anula');
    if (transfer.status === 'void') throw AppError.conflict('El traslado ya está anulado');

    const voidDate = await today(companyId, transaction);
    await transfer.update({ status: 'void', voidReason: data.reason, voidedAt: new Date(), voidedByUserId: actor.userId ?? null }, { transaction });
    const reversal = await AccountTransfer.create(
      {
        companyId,
        kind: 'reversal',
        reversesTransferId: transfer.id,
        fromAccountId: transfer.toAccountId,
        toAccountId: transfer.fromAccountId,
        transferDate: voidDate,
        amountFrom: transfer.amountTo,
        amountTo: transfer.amountFrom,
        exchangeRate: divideDecimal(transfer.amountFrom, transfer.amountTo),
        reference: transfer.code,
        notes: `Anulación de ${transfer.code}: ${data.reason}`.slice(0, 1000),
        status: 'confirmed',
        createdByUserId: actor.userId ?? null,
      },
      { transaction }
    );
    await audit.record(
      {
        ...actor,
        action: 'account_transfer.voided',
        entityType: 'account_transfer',
        entityId: transfer.id,
        oldValues: { status: 'confirmed' },
        newValues: { status: 'void', voidReason: data.reason, reversalId: reversal.id, reversalDate: voidDate },
      },
      transaction
    );
    return present(transfer, transaction);
  });
}

module.exports = { list, getById, create, voidTransfer };
