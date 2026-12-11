'use strict';

/**
 * Cuentas financieras: bancos, caja y billeteras (Fase 13, tarea 13.1).
 *
 * Reglas:
 * - Cada cuenta maneja una sola moneda, que debe estar activa en la empresa.
 * - Del número de cuenta solo se guardan los últimos 4 dígitos.
 * - El saldo inicial (puede ser negativo) y su fecha son el punto de partida
 *   del saldo; la fecha no puede ser futura. La moneda, el saldo inicial y su
 *   fecha solo se cambian mientras la cuenta no tenga movimientos (pagos
 *   confirmados o anulados y traslados).
 * - No se borran: se desactivan. El nombre no se repite en la empresa.
 * - Todo cambio queda en auditoría (sin mostrar nunca un número completo).
 */
const { Op, UniqueConstraintError } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, AccountTransfer, CoffeeInvestment, CoffeePayroll, CoffeeSale, FinancialAccount, OwnerWithdrawal, Payment } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { todayIn } = require('../utils/dates');
const { sameDecimal } = require('../utils/decimal');
const currencyService = require('./currency.service');
const audit = require('./audit.service');

const FIELDS = ['name', 'type', 'currencyCode', 'bankName', 'accountLast4', 'openingBalance', 'openingDate', 'isActive', 'notes'];
/** Definen el punto de partida del saldo: no cambian si ya hay movimientos. */
const OPENING_FIELDS = ['currencyCode', 'openingBalance', 'openingDate'];

const invalid = (field, message) => AppError.validation([{ field, location: 'body', message }]);

function serialize(account) {
  return {
    id: account.id,
    name: account.name,
    type: account.type,
    currencyCode: account.currencyCode,
    bankName: account.bankName,
    accountLast4: account.accountLast4,
    openingBalance: account.openingBalance,
    openingDate: account.openingDate,
    isActive: account.isActive,
    notes: account.notes,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
  };
}

const snapshot = (account) => Object.fromEntries(FIELDS.map((f) => [f, account[f] ?? null]));

const duplicate = () =>
  AppError.conflict('Ya existe una cuenta con ese nombre', [{ field: 'name', message: 'Nombre en uso' }]);

/**
 * ¿La cuenta ya tiene movimientos? Cuentan los pagos confirmados o anulados
 * (los borradores no mueven dinero), los traslados de entrada o de salida, los
 * retiros del dueño y las inversiones de NexCoffe pagadas desde la cuenta.
 */
async function hasMovements(companyId, accountId, transaction) {
  const payments = await Payment.count({ where: { companyId, financialAccountId: accountId, status: { [Op.ne]: 'draft' } }, transaction });
  if (payments > 0) return true;
  const transfers = await AccountTransfer.count({
    where: { companyId, [Op.or]: [{ fromAccountId: accountId }, { toAccountId: accountId }] },
    transaction,
  });
  if (transfers > 0) return true;
  // Retiros del dueño (Fase 31) y NexCoffe (inversiones, Fase 34; planillas y ventas, Fase 35) también mueven el saldo.
  const counts = await Promise.all(
    [OwnerWithdrawal, CoffeeInvestment, CoffeePayroll, CoffeeSale].map((model) => model.count({ where: { companyId, financialAccountId: accountId }, transaction }))
  );
  return counts.some((n) => n > 0);
}

async function assertOpeningDate(companyId, date, transaction) {
  const { timezone } = await currencyService.getBaseCurrency(companyId, transaction);
  if (date > todayIn(timezone)) throw invalid('openingDate', 'La fecha del saldo inicial no puede ser futura');
}

/* ------------------------------------------------------------------ */

async function list(companyId, { includeInactive = false } = {}) {
  const where = tenantWhere(companyId);
  if (!includeInactive) where.isActive = true;
  const accounts = await FinancialAccount.findAll({ where, order: [['isActive', 'DESC'], ['name', 'ASC']] });
  return accounts.map(serialize);
}

async function getById(companyId, id) {
  return serialize(await findInCompany(FinancialAccount, companyId, id, { notFoundMessage: 'Cuenta no encontrada' }));
}

async function create(companyId, data, actor) {
  try {
    return await sequelize.transaction(async (transaction) => {
      const { baseCurrency, timezone } = await currencyService.getBaseCurrency(companyId, transaction);
      const values = {
        name: data.name,
        type: data.type,
        currencyCode: data.currencyCode ?? baseCurrency,
        bankName: data.bankName ?? null,
        accountLast4: data.accountLast4 ?? null,
        openingBalance: data.openingBalance ?? '0',
        openingDate: data.openingDate ?? todayIn(timezone),
        isActive: true,
        notes: data.notes ?? null,
      };
      await currencyService.assertActiveCurrency(companyId, values.currencyCode, transaction);
      await assertOpeningDate(companyId, values.openingDate, transaction);

      const account = await FinancialAccount.create({ companyId, ...values }, { transaction });
      await audit.record(
        { ...actor, action: 'financial_account.created', entityType: 'financial_account', entityId: account.id, newValues: snapshot(account) },
        transaction
      );
      // Releer: la respuesta muestra lo guardado (p. ej. "-350000.00"), no lo enviado.
      await account.reload({ transaction });
      return serialize(account);
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw duplicate();
    throw error;
  }
}

async function update(companyId, id, data, actor) {
  try {
    return await sequelize.transaction(async (transaction) => {
      const account = await findInCompany(FinancialAccount, companyId, id, {
        lock: transaction.LOCK.UPDATE,
        transaction,
        notFoundMessage: 'Cuenta no encontrada',
      });
      const before = snapshot(account);
      const changes = Object.fromEntries(
        FIELDS.filter((f) => data[f] !== undefined)
          .map((f) => [f, data[f] ?? null])
          .filter(([f, value]) => (f === 'openingBalance' && value !== null ? !sameDecimal(value, before[f], 2) : value !== before[f]))
      );

      const touchesOpening = OPENING_FIELDS.find((f) => f in changes);
      if (touchesOpening && (await hasMovements(companyId, account.id, transaction))) {
        throw AppError.conflict('La cuenta ya tiene movimientos: la moneda y el saldo inicial no se cambian', [
          { field: touchesOpening, message: 'Cuenta con movimientos' },
        ]);
      }
      if ('currencyCode' in changes) await currencyService.assertActiveCurrency(companyId, changes.currencyCode, transaction);
      if ('openingDate' in changes) await assertOpeningDate(companyId, changes.openingDate, transaction);

      const diff = audit.diffValues(before, { ...before, ...changes }, Object.keys(changes));
      if (diff) {
        await account.update(changes, { transaction });
        const action = 'isActive' in changes && Object.keys(changes).length === 1
          ? (changes.isActive ? 'financial_account.activated' : 'financial_account.deactivated')
          : 'financial_account.updated';
        await audit.record({ ...actor, action, entityType: 'financial_account', entityId: account.id, ...diff }, transaction);
      }
      await account.reload({ transaction });
      return serialize(account);
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw duplicate();
    throw error;
  }
}

module.exports = { list, getById, create, update };
