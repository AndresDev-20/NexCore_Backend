'use strict';

/**
 * Planillas de NexCoffe (Fase 35): el pago semanal a los recolectores.
 *
 * Reglas:
 * - Paga los pesajes SIN PAGAR de una semana (lunes a domingo), de todos los
 *   recolectores o de los elegidos. Monto = suma de lo que se les debe; queda
 *   el detalle por recolector (breakdown) tal como se pagó. Código PLA-0001.
 * - Fecha de pago no futura. Va en la moneda base.
 * - De dónde sale la plata: una cuenta de NexCore (activa, en moneda base;
 *   baja su saldo y el flujo de caja de Nexoon, SIN ser gasto ni cambiar su
 *   utilidad; avisa si queda en negativo), préstamo (con nota), dinero propio u otro.
 * - No se edita lo que mueve plata: se ANULA (con motivo). Anular crea el
 *   compensatorio con la fecha de hoy y libera los pesajes (se pueden corregir
 *   y volver a pagar). Lo descriptivo (nota del origen, notas) sí se corrige.
 */
const { Op, UniqueConstraintError } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, CoffeePayroll, CoffeePicker, CoffeeWeighing, FinancialAccount, User } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { addDecimal, normalizeDecimal } = require('../utils/decimal');
const sequenceService = require('./sequence.service');
const audit = require('./audit.service');
const currencyService = require('./currency.service');
const { today, invalid } = require('./finance-document.helpers');
const { baseAccount, negativeBalanceWarning, weekStartOf, addDays } = require('./coffee-money.helpers');
const { PAYROLL_SEQUENCE, PAYROLL_PREFIX } = require('../constants/coffee');

const NOT_FOUND = 'Planilla no encontrada';
const money = (v) => normalizeDecimal(v ?? '0', 2);
const person = (u) => (u ? { id: u.id, fullName: u.fullName } : null);
const includes = [
  { model: FinancialAccount, as: 'account', attributes: ['id', 'name', 'type', 'currencyCode'] },
  { model: CoffeePayroll, as: 'reverses', attributes: ['id', 'code', 'payDate'] },
  { model: CoffeePayroll, as: 'reversal', attributes: ['id', 'payDate'] },
  { model: User, as: 'createdBy', attributes: ['id', 'fullName'], paranoid: false },
  { model: User, as: 'voidedBy', attributes: ['id', 'fullName'], paranoid: false },
];

function serialize(p) {
  return {
    id: p.id,
    code: p.code ?? p.reverses?.code ?? null,
    kind: p.kind,
    status: p.status,
    weekStart: p.weekStart,
    weekEnd: p.weekEnd,
    payDate: p.payDate,
    kilos: p.kilos,
    pickers: p.pickers,
    breakdown: p.breakdown,
    fundingSource: p.fundingSource,
    account: p.account ? { id: p.account.id, name: p.account.name, type: p.account.type, currencyCode: p.account.currencyCode } : null,
    fundingNote: p.fundingNote,
    currencyCode: p.currencyCode,
    amount: p.amount,
    amountBase: p.amountBase,
    notes: p.notes,
    reverses: p.reverses ? { id: p.reverses.id, code: p.reverses.code, payDate: p.reverses.payDate } : null,
    reversal: p.reversal ? { id: p.reversal.id, payDate: p.reversal.payDate } : null,
    createdBy: person(p.createdBy),
    voidedBy: person(p.voidedBy),
    voidedAt: p.voidedAt,
    voidReason: p.voidReason,
    createdAt: p.createdAt,
  };
}

const SNAPSHOT_FIELDS = ['code', 'weekStart', 'weekEnd', 'payDate', 'kilos', 'pickers', 'fundingSource', 'financialAccountId', 'fundingNote', 'currencyCode', 'amount', 'notes', 'status'];
const snapshot = (p) => Object.fromEntries(SNAPSHOT_FIELDS.map((f) => [f, p[f] ?? null]));

async function present(payroll, transaction) {
  await payroll.reload({ include: includes, transaction });
  return serialize(payroll);
}

/** Filtros: dateFrom/dateTo (fecha de pago), status, fundingSource, accountId, includeReversals. */
async function list(companyId, filters = {}) {
  const { page, limit, offset } = getPagination(filters);
  const where = tenantWhere(companyId, { kind: filters.includeReversals ? ['payroll', 'reversal'] : 'payroll' });
  if (filters.status) where.status = filters.status;
  if (filters.fundingSource) where.fundingSource = filters.fundingSource;
  if (filters.accountId) where.financialAccountId = filters.accountId;
  if (filters.dateFrom || filters.dateTo) {
    where.payDate = { ...(filters.dateFrom ? { [Op.gte]: filters.dateFrom } : {}), ...(filters.dateTo ? { [Op.lte]: filters.dateTo } : {}) };
  }
  const [{ rows, count }, vigentes] = await Promise.all([
    CoffeePayroll.findAndCountAll({ where, include: includes, order: [['payDate', 'DESC'], ['createdAt', 'DESC']], limit, offset, distinct: true }),
    CoffeePayroll.findAll({ where: { ...where, kind: 'payroll', status: 'confirmed' }, attributes: ['amountBase', 'kilos'], raw: true }),
  ]);
  const totals = vigentes.reduce((acc, r) => ({ count: acc.count + 1, amountBase: addDecimal(acc.amountBase, r.amountBase), kilos: addDecimal(acc.kilos, r.kilos) }), {
    count: 0,
    amountBase: '0.00',
    kilos: '0.00',
  });
  return { rows: rows.map(serialize), meta: { ...buildPaginationMeta({ total: count, page, limit }), totals } };
}

async function getById(companyId, id) {
  return serialize(await findInCompany(CoffeePayroll, companyId, id, { include: includes, notFoundMessage: NOT_FOUND }));
}

/**
 * data: { weekStart, pickerIds?, payDate?, fundingSource, financialAccountId?, fundingNote?, notes? }
 */
async function create(companyId, data, actor) {
  try {
    return await sequelize.transaction(async (transaction) => {
      const weekStart = weekStartOf(data.weekStart);
      const weekEnd = addDays(weekStart, 6);
      const currentDay = await today(companyId, transaction);
      const payDate = data.payDate ?? currentDay;
      if (payDate > currentDay) throw invalid('payDate', 'La fecha de pago no puede ser futura');

      const where = tenantWhere(companyId, { payrollId: null, weighDate: { [Op.between]: [weekStart, weekEnd] } });
      if (data.pickerIds?.length) where.pickerId = data.pickerIds;
      const weighings = await CoffeeWeighing.findAll({
        where,
        include: [{ model: CoffeePicker, as: 'picker', attributes: ['id', 'name'] }],
        order: [['weighDate', 'ASC']],
        lock: transaction.LOCK.UPDATE,
        transaction,
      });
      if (!weighings.length) throw AppError.conflict('No hay pesajes por pagar en esa semana');

      const lines = new Map();
      for (const w of weighings) {
        const line = lines.get(w.pickerId) ?? { pickerId: w.pickerId, name: w.picker.name, kilos: '0.00', amount: '0.00', weighings: 0 };
        line.kilos = addDecimal(line.kilos, w.kilos);
        line.amount = addDecimal(line.amount, w.amount);
        line.weighings += 1;
        lines.set(w.pickerId, line);
      }
      const breakdown = [...lines.values()].sort((a, b) => a.name.localeCompare(b.name, 'es'));
      const amount = breakdown.reduce((acc, l) => addDecimal(acc, l.amount), '0.00');
      const kilos = breakdown.reduce((acc, l) => addDecimal(acc, l.kilos), '0.00');

      let account = null;
      let currencyCode;
      if (data.fundingSource === 'account') {
        ({ account, baseCurrency: currencyCode } = await baseAccount(companyId, data.financialAccountId, payDate, transaction, { what: 'el pago a los recolectores' }));
      } else {
        if (data.financialAccountId) throw invalid('financialAccountId', 'Solo se elige cuenta cuando la plata sale de una cuenta de NexCore');
        if (data.fundingSource === 'loan' && !data.fundingNote) throw invalid('fundingNote', 'Escribe de quién es el préstamo');
        ({ baseCurrency: currencyCode } = await currencyService.getBaseCurrency(companyId, transaction));
      }

      const code = await sequenceService.nextCode(companyId, PAYROLL_SEQUENCE, PAYROLL_PREFIX, transaction);
      const payroll = await CoffeePayroll.create(
        {
          companyId,
          code,
          kind: 'payroll',
          weekStart,
          weekEnd,
          payDate,
          kilos,
          pickers: breakdown.length,
          breakdown,
          fundingSource: data.fundingSource,
          financialAccountId: account?.id ?? null,
          fundingNote: data.fundingNote || null,
          currencyCode,
          amount,
          amountBase: amount,
          notes: data.notes || null,
          status: 'confirmed',
          createdByUserId: actor.userId ?? null,
        },
        { transaction }
      );
      await CoffeeWeighing.update({ payrollId: payroll.id }, { where: { id: weighings.map((w) => w.id) }, transaction });
      await audit.record(
        { ...actor, action: 'coffee_payroll.created', entityType: 'coffee_payroll', entityId: payroll.id, newValues: { ...snapshot(payroll), weighings: weighings.length, breakdown } },
        transaction
      );
      const warnings = account ? await negativeBalanceWarning(companyId, account, payDate, transaction) : [];
      return { ...(await present(payroll, transaction)), warnings };
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw AppError.conflict('El consecutivo de la planilla ya existe: inténtalo de nuevo');
    throw error;
  }
}

/** Corrige lo descriptivo: la nota del origen y las notas. */
async function update(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const payroll = await findInCompany(CoffeePayroll, companyId, id, { lock: transaction.LOCK.UPDATE, transaction, notFoundMessage: NOT_FOUND });
    if (payroll.kind === 'reversal') throw AppError.conflict('Un movimiento compensatorio no se edita');
    if (payroll.status === 'void') throw AppError.conflict('La planilla está anulada');
    const values = {};
    for (const field of ['fundingNote', 'notes']) if (data[field] !== undefined) values[field] = data[field] || null;
    const fundingNote = values.fundingNote !== undefined ? values.fundingNote : payroll.fundingNote;
    if (payroll.fundingSource === 'loan' && !fundingNote) throw invalid('fundingNote', 'Escribe de quién es el préstamo');
    const before = { fundingNote: payroll.fundingNote, notes: payroll.notes };
    await payroll.update(values, { transaction });
    const changed = Object.keys(values).filter((f) => String(before[f] ?? '') !== String(payroll[f] ?? ''));
    if (changed.length) {
      await audit.record(
        {
          ...actor,
          action: 'coffee_payroll.updated',
          entityType: 'coffee_payroll',
          entityId: payroll.id,
          oldValues: Object.fromEntries(changed.map((f) => [f, before[f]])),
          newValues: Object.fromEntries(changed.map((f) => [f, payroll[f]])),
        },
        transaction
      );
    }
    return present(payroll, transaction);
  });
}

/** data: { reason }. Compensatorio con la fecha de hoy; los pesajes quedan sin pagar. */
async function voidPayroll(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const payroll = await findInCompany(CoffeePayroll, companyId, id, { lock: transaction.LOCK.UPDATE, transaction, notFoundMessage: NOT_FOUND });
    if (payroll.kind === 'reversal') throw AppError.conflict('Un movimiento compensatorio no se anula');
    if (payroll.status === 'void') throw AppError.conflict('La planilla ya está anulada');

    const voidDate = await today(companyId, transaction);
    const [released] = await CoffeeWeighing.update({ payrollId: null }, { where: { companyId, payrollId: payroll.id }, transaction });
    await payroll.update({ status: 'void', voidReason: data.reason, voidedAt: new Date(), voidedByUserId: actor.userId ?? null }, { transaction });
    const reversal = await CoffeePayroll.create(
      {
        companyId,
        kind: 'reversal',
        reversesPayrollId: payroll.id,
        weekStart: payroll.weekStart,
        weekEnd: payroll.weekEnd,
        payDate: voidDate,
        kilos: payroll.kilos,
        pickers: payroll.pickers,
        breakdown: payroll.breakdown,
        fundingSource: payroll.fundingSource,
        financialAccountId: payroll.financialAccountId,
        fundingNote: payroll.fundingNote,
        currencyCode: payroll.currencyCode,
        amount: payroll.amount,
        amountBase: payroll.amountBase,
        notes: `Anulación de ${payroll.code}: ${data.reason}`.slice(0, 1000),
        status: 'confirmed',
        createdByUserId: actor.userId ?? null,
      },
      { transaction }
    );
    await audit.record(
      {
        ...actor,
        action: 'coffee_payroll.voided',
        entityType: 'coffee_payroll',
        entityId: payroll.id,
        oldValues: { status: 'confirmed' },
        newValues: { status: 'void', voidReason: data.reason, reversalId: reversal.id, reversalDate: voidDate, releasedWeighings: released },
      },
      transaction
    );
    return present(payroll, transaction);
  });
}

/** Total vigente pagado a recolectores (moneda base), opcionalmente hasta/desde fechas. */
async function paidTotal(companyId, { dateFrom, dateTo } = {}) {
  const where = tenantWhere(companyId, { kind: 'payroll', status: 'confirmed' });
  if (dateFrom || dateTo) where.payDate = { ...(dateFrom ? { [Op.gte]: dateFrom } : {}), ...(dateTo ? { [Op.lte]: dateTo } : {}) };
  const total = await CoffeePayroll.sum('amountBase', { where });
  return money(total);
}

module.exports = { list, getById, create, update, voidPayroll, paidTotal };
