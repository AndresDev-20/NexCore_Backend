'use strict';

/**
 * Gastos personales: retiros del dueño (Fase 31, tarea 31.1).
 *
 * Reglas:
 * - Un retiro es dinero que el dueño saca de una cuenta para gastos
 *   personales (la coraza de la moto, la bajada al pueblo). Baja el saldo de
 *   la cuenta y el flujo de caja, pero NO es gasto del negocio: no cambia el
 *   causado ni la utilidad. Los gastos del negocio siguen siendo cuentas por
 *   pagar (gasto ya pagado).
 * - Se registra confirmado con código RET-0001, en la moneda de la cuenta y
 *   con la tasa a la moneda base de su fecha (registrada o escrita).
 * - Cuenta de la empresa y activa; fecha no futura ni anterior al saldo
 *   inicial de la cuenta; categoría de tipo «personal», de la empresa y activa.
 * - Si deja la cuenta en negativo se avisa (warnings) pero no se impide: el
 *   dinero pudo salir de una fuente que no está en NexCore.
 * - ANULAR (con motivo) no borra: crea el movimiento compensatorio con la
 *   fecha de la anulación; los saldos de fechas pasadas no cambian.
 * - Todo queda en auditoría, en la misma transacción. Solo con finance.personal
 *   (el detalle de los gastos personales es privado).
 */
const { Op, UniqueConstraintError } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, Category, FinancialAccount, OwnerWithdrawal, User } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { addDecimal, compareDecimal, normalizeDecimal } = require('../utils/decimal');
const sequenceService = require('./sequence.service');
const audit = require('./audit.service');
const { accountBalance } = require('./finance-summary.service');
const { today, resolveRate, invalid } = require('./finance-document.helpers');

const SEQUENCE = 'owner_withdrawal';
const PREFIX = 'RET-';
const NOT_FOUND = 'Gasto personal no encontrado';

const userAttributes = ['id', 'fullName'];
const includes = [
  { model: FinancialAccount, as: 'account', attributes: ['id', 'name', 'type', 'currencyCode'] },
  { model: Category, as: 'category', attributes: ['id', 'name'] },
  { model: OwnerWithdrawal, as: 'reverses', attributes: ['id', 'code', 'withdrawalDate'] },
  { model: OwnerWithdrawal, as: 'reversal', attributes: ['id', 'withdrawalDate'] },
  { model: User, as: 'createdBy', attributes: userAttributes, paranoid: false },
  { model: User, as: 'voidedBy', attributes: userAttributes, paranoid: false },
];

const person = (u) => (u ? { id: u.id, fullName: u.fullName } : null);

function serialize(w) {
  return {
    id: w.id,
    code: w.code ?? w.reverses?.code ?? null,
    kind: w.kind,
    status: w.status,
    account: w.account ? { id: w.account.id, name: w.account.name, type: w.account.type, currencyCode: w.account.currencyCode } : null,
    category: w.category ? { id: w.category.id, name: w.category.name } : null,
    withdrawalDate: w.withdrawalDate,
    currencyCode: w.currencyCode,
    amount: w.amount,
    exchangeRate: w.exchangeRate,
    amountBase: w.amountBase,
    description: w.description,
    notes: w.notes,
    reverses: w.reverses ? { id: w.reverses.id, code: w.reverses.code, withdrawalDate: w.reverses.withdrawalDate } : null,
    reversal: w.reversal ? { id: w.reversal.id, withdrawalDate: w.reversal.withdrawalDate } : null,
    createdBy: person(w.createdBy),
    voidedBy: person(w.voidedBy),
    voidedAt: w.voidedAt,
    voidReason: w.voidReason,
    createdAt: w.createdAt,
  };
}

const SNAPSHOT_FIELDS = ['code', 'financialAccountId', 'categoryId', 'withdrawalDate', 'currencyCode', 'amount', 'exchangeRate', 'amountBase', 'description', 'notes', 'status'];
const snapshot = (w) => Object.fromEntries(SNAPSHOT_FIELDS.map((f) => [f, w[f] ?? null]));

async function present(withdrawal, transaction) {
  await withdrawal.reload({ include: includes, transaction });
  return serialize(withdrawal);
}

/** Condiciones de los filtros (los compensatorios solo si se piden). */
function whereOf(companyId, filters) {
  const where = tenantWhere(companyId, { kind: filters.includeReversals ? ['withdrawal', 'reversal'] : 'withdrawal' });
  if (filters.status) where.status = filters.status;
  if (filters.accountId) where.financialAccountId = filters.accountId;
  if (filters.categoryId) where.categoryId = filters.categoryId;
  if (filters.dateFrom || filters.dateTo) {
    where.withdrawalDate = { ...(filters.dateFrom ? { [Op.gte]: filters.dateFrom } : {}), ...(filters.dateTo ? { [Op.lte]: filters.dateTo } : {}) };
  }
  if (filters.search) where.description = { [Op.like]: `%${String(filters.search).replace(/[%_\\]/g, '\\$&')}%` };
  return where;
}

/**
 * Totales del período de los retiros VIGENTES (sin anulados): por moneda (sin
 * convertir), en moneda base y por categoría (en moneda base).
 */
async function totalsOf(where) {
  const vigentes = { ...where, kind: 'withdrawal', status: 'confirmed' };
  const [byCurrency, byCategory] = await Promise.all([
    OwnerWithdrawal.findAll({
      where: vigentes,
      attributes: ['currencyCode', [sequelize.fn('COUNT', sequelize.col('id')), 'count'], [sequelize.fn('SUM', sequelize.col('amount')), 'amount'], [sequelize.fn('SUM', sequelize.col('amount_base')), 'amountBase']],
      group: ['currencyCode'],
      raw: true,
    }),
    OwnerWithdrawal.findAll({
      where: vigentes,
      attributes: ['categoryId', [sequelize.fn('COUNT', sequelize.col('OwnerWithdrawal.id')), 'count'], [sequelize.fn('SUM', sequelize.col('amount_base')), 'amountBase']],
      include: [{ model: Category, as: 'category', attributes: ['name'] }],
      group: ['categoryId', 'category.id', 'category.name'],
      raw: true,
      nest: true,
    }),
  ]);
  const money = (v) => normalizeDecimal(v ?? '0', 2);
  return {
    count: byCurrency.reduce((n, r) => n + Number(r.count), 0),
    amountBase: byCurrency.reduce((acc, r) => addDecimal(acc, money(r.amountBase)), '0.00'),
    byCurrency: byCurrency.map((r) => ({ currencyCode: r.currencyCode, count: Number(r.count), amount: money(r.amount) })).sort((a, b) => a.currencyCode.localeCompare(b.currencyCode)),
    byCategory: byCategory
      .map((r) => ({ categoryId: r.categoryId, name: r.category?.name ?? null, count: Number(r.count), amountBase: money(r.amountBase) }))
      .sort((a, b) => compareDecimal(b.amountBase, a.amountBase)),
  };
}

/** Listado con filtros (dateFrom, dateTo, accountId, categoryId, status, search) y totales del filtro. */
async function list(companyId, filters) {
  const { page, limit, offset } = getPagination(filters);
  const where = whereOf(companyId, filters);
  const [{ rows, count }, totals] = await Promise.all([
    OwnerWithdrawal.findAndCountAll({
      where,
      include: includes,
      order: [['withdrawalDate', filters.order === 'asc' ? 'ASC' : 'DESC'], ['createdAt', 'DESC']],
      limit,
      offset,
      distinct: true,
    }),
    totalsOf(where),
  ]);
  return { rows: rows.map(serialize), meta: { ...buildPaginationMeta({ total: count, page, limit }), totals } };
}

async function getById(companyId, id) {
  return serialize(await findInCompany(OwnerWithdrawal, companyId, id, { include: includes, notFoundMessage: NOT_FOUND }));
}

/** Aviso si el retiro deja la cuenta en negativo a su fecha (no lo impide). */
async function negativeBalanceWarning(companyId, account, date, transaction) {
  const balance = await accountBalance(companyId, account, date, transaction);
  if (balance === null || compareDecimal(balance, '0') >= 0) return [];
  return [{ code: 'NEGATIVE_BALANCE', message: `La cuenta ${account.name} queda en ${balance} ${account.currencyCode} el ${date}. Si el dinero salió de otra fuente, regístrala en NexCore.`, balance }];
}

/** data: { financialAccountId, categoryId, withdrawalDate?, amount, description, notes?, exchangeRate? } */
async function create(companyId, data, actor) {
  try {
    return await sequelize.transaction(async (transaction) => {
      const account = await FinancialAccount.findOne({ where: tenantWhere(companyId, { id: data.financialAccountId }), transaction });
      if (!account) throw invalid('financialAccountId', 'La cuenta no existe en la empresa');
      if (!account.isActive) throw invalid('financialAccountId', `La cuenta ${account.name} está desactivada`);

      const category = await Category.findOne({ where: tenantWhere(companyId, { id: data.categoryId }), transaction });
      if (!category) throw invalid('categoryId', 'La categoría no existe en la empresa');
      if (category.type !== 'personal') throw invalid('categoryId', 'Debe ser una categoría de gasto personal');
      if (!category.isActive) throw invalid('categoryId', `La categoría ${category.name} está desactivada`);

      const currentDay = await today(companyId, transaction);
      const withdrawalDate = data.withdrawalDate ?? currentDay;
      if (withdrawalDate > currentDay) throw invalid('withdrawalDate', 'La fecha del gasto no puede ser futura');
      if (withdrawalDate < account.openingDate) {
        throw invalid('withdrawalDate', `La fecha es anterior al saldo inicial de ${account.name} (${account.openingDate}): cambia la fecha de apertura de la cuenta`);
      }

      const amount = normalizeDecimal(data.amount, 2);
      if (compareDecimal(amount, '0') <= 0) throw invalid('amount', 'El monto debe ser mayor que cero');
      const { exchangeRate, totalBase: amountBase } = await resolveRate(companyId, { currencyCode: account.currencyCode, date: withdrawalDate, total: amount, manualRate: data.exchangeRate });

      const code = await sequenceService.nextCode(companyId, SEQUENCE, PREFIX, transaction);
      const withdrawal = await OwnerWithdrawal.create(
        {
          companyId,
          code,
          kind: 'withdrawal',
          financialAccountId: account.id,
          categoryId: category.id,
          withdrawalDate,
          currencyCode: account.currencyCode,
          amount,
          exchangeRate,
          amountBase,
          description: data.description,
          notes: data.notes ?? null,
          status: 'confirmed',
          createdByUserId: actor.userId ?? null,
        },
        { transaction }
      );
      await audit.record({ ...actor, action: 'owner_withdrawal.created', entityType: 'owner_withdrawal', entityId: withdrawal.id, newValues: snapshot(withdrawal) }, transaction);
      const warnings = await negativeBalanceWarning(companyId, account, withdrawalDate, transaction);
      return { ...(await present(withdrawal, transaction)), warnings };
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw AppError.conflict('El consecutivo del gasto ya existe: inténtalo de nuevo');
    throw error;
  }
}

/** data: { reason }. Crea el compensatorio con la fecha de hoy. */
async function voidWithdrawal(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const withdrawal = await findInCompany(OwnerWithdrawal, companyId, id, { lock: transaction.LOCK.UPDATE, transaction, notFoundMessage: NOT_FOUND });
    if (withdrawal.kind === 'reversal') throw AppError.conflict('Un movimiento compensatorio no se anula');
    if (withdrawal.status === 'void') throw AppError.conflict('El gasto ya está anulado');

    const voidDate = await today(companyId, transaction);
    await withdrawal.update({ status: 'void', voidReason: data.reason, voidedAt: new Date(), voidedByUserId: actor.userId ?? null }, { transaction });
    const reversal = await OwnerWithdrawal.create(
      {
        companyId,
        kind: 'reversal',
        reversesWithdrawalId: withdrawal.id,
        financialAccountId: withdrawal.financialAccountId,
        categoryId: withdrawal.categoryId,
        withdrawalDate: voidDate,
        currencyCode: withdrawal.currencyCode,
        amount: withdrawal.amount,
        // Misma tasa del original: el compensatorio deshace exactamente lo mismo en moneda base.
        exchangeRate: withdrawal.exchangeRate,
        amountBase: withdrawal.amountBase,
        description: `Anulación de ${withdrawal.code}: ${data.reason}`.slice(0, 300),
        status: 'confirmed',
        createdByUserId: actor.userId ?? null,
      },
      { transaction }
    );
    await audit.record(
      {
        ...actor,
        action: 'owner_withdrawal.voided',
        entityType: 'owner_withdrawal',
        entityId: withdrawal.id,
        oldValues: { status: 'confirmed' },
        newValues: { status: 'void', voidReason: data.reason, reversalId: reversal.id, reversalDate: voidDate },
      },
      transaction
    );
    return present(withdrawal, transaction);
  });
}

module.exports = { list, getById, create, voidWithdrawal };
