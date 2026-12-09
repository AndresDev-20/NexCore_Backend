'use strict';

/**
 * Inversiones de NexCoffe (Fase 34): todo lo que se le echa al cultivo.
 *
 * Reglas:
 * - Código CAF-0001; confirmada al registrarse. A un lote o a toda la finca
 *   (sin lote). No a un lote retirado.
 * - Fecha no futura (puede ser antes de la siembra: preparación, almácigo).
 * - Cantidad y unidad van juntas (o ninguna).
 * - ORIGEN DEL DINERO:
 *   · account: una cuenta de NexCore activa. Va en la moneda de la cuenta, la
 *     fecha no puede ser anterior a su saldo inicial (para lo de antes está
 *     «historic») y baja su saldo y el flujo de caja de Nexoon, SIN ser gasto
 *     ni cambiar la utilidad. Si deja la cuenta en negativo, se avisa.
 *   · historic: dinero de Nexoon gastado antes de usar NexCore (ya está en el
 *     saldo inicial; no se descuenta otra vez).
 *   · loan: préstamo; hay que escribir de quién (funding_note).
 *   · own / other: dinero propio por fuera de NexCore u otra fuente.
 *   Sin cuenta, la moneda es la base salvo que se elija otra activa.
 * - Lo que mueve dinero (monto, moneda, fecha, origen, cuenta) no se edita:
 *   se ANULA (con motivo) y se registra de nuevo. Anular no borra: crea el
 *   compensatorio con la fecha de la anulación. Lo descriptivo (lote, labor,
 *   producto, cantidad, notas) sí se corrige, con auditoría.
 */
const { Op, UniqueConstraintError } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, CoffeeInvestment, CoffeeLot, FinancialAccount, User } = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { addDecimal, compareDecimal, normalizeDecimal } = require('../utils/decimal');
const sequenceService = require('./sequence.service');
const audit = require('./audit.service');
const currencyService = require('./currency.service');
const { accountBalance } = require('./finance-summary.service');
const { today, resolveRate, invalid } = require('./finance-document.helpers');
const { INVESTMENT_SEQUENCE, INVESTMENT_PREFIX } = require('../constants/coffee');

const NOT_FOUND = 'Inversión no encontrada';
const userAttributes = ['id', 'fullName'];
const includes = [
  { model: CoffeeLot, as: 'lot', attributes: ['id', 'code', 'name'] },
  { model: FinancialAccount, as: 'account', attributes: ['id', 'name', 'type', 'currencyCode'] },
  { model: CoffeeInvestment, as: 'reverses', attributes: ['id', 'code', 'investmentDate'] },
  { model: CoffeeInvestment, as: 'reversal', attributes: ['id', 'investmentDate'] },
  { model: User, as: 'createdBy', attributes: userAttributes, paranoid: false },
  { model: User, as: 'voidedBy', attributes: userAttributes, paranoid: false },
];
const person = (u) => (u ? { id: u.id, fullName: u.fullName } : null);
const money = (v) => normalizeDecimal(v ?? '0', 2);

function serialize(i) {
  return {
    id: i.id,
    code: i.code ?? i.reverses?.code ?? null,
    kind: i.kind,
    status: i.status,
    lot: i.lot ? { id: i.lot.id, code: i.lot.code, name: i.lot.name } : null,
    activityType: i.activityType,
    investmentDate: i.investmentDate,
    description: i.description,
    product: i.product,
    quantity: i.quantity,
    unit: i.unit,
    fundingSource: i.fundingSource,
    account: i.account ? { id: i.account.id, name: i.account.name, type: i.account.type, currencyCode: i.account.currencyCode } : null,
    fundingNote: i.fundingNote,
    currencyCode: i.currencyCode,
    amount: i.amount,
    exchangeRate: i.exchangeRate,
    amountBase: i.amountBase,
    notes: i.notes,
    reverses: i.reverses ? { id: i.reverses.id, code: i.reverses.code, investmentDate: i.reverses.investmentDate } : null,
    reversal: i.reversal ? { id: i.reversal.id, investmentDate: i.reversal.investmentDate } : null,
    createdBy: person(i.createdBy),
    voidedBy: person(i.voidedBy),
    voidedAt: i.voidedAt,
    voidReason: i.voidReason,
    createdAt: i.createdAt,
  };
}

const SNAPSHOT_FIELDS = ['code', 'lotId', 'activityType', 'investmentDate', 'description', 'product', 'quantity', 'unit', 'fundingSource', 'financialAccountId', 'fundingNote', 'currencyCode', 'amount', 'exchangeRate', 'amountBase', 'notes', 'status'];
const snapshot = (i) => Object.fromEntries(SNAPSHOT_FIELDS.map((f) => [f, i[f] ?? null]));

async function present(investment, transaction) {
  await investment.reload({ include: includes, transaction });
  return serialize(investment);
}

/** Filtros: lotId (o 'farm' = toda la finca), activityType, fundingSource, accountId, status, dateFrom, dateTo, search. */
function whereOf(companyId, filters) {
  const where = tenantWhere(companyId, { kind: filters.includeReversals ? ['investment', 'reversal'] : 'investment' });
  if (filters.lotId === 'farm') where.lotId = null;
  else if (filters.lotId) where.lotId = filters.lotId;
  if (filters.activityType) where.activityType = filters.activityType;
  if (filters.fundingSource) where.fundingSource = filters.fundingSource;
  if (filters.accountId) where.financialAccountId = filters.accountId;
  if (filters.status) where.status = filters.status;
  if (filters.dateFrom || filters.dateTo) {
    where.investmentDate = { ...(filters.dateFrom ? { [Op.gte]: filters.dateFrom } : {}), ...(filters.dateTo ? { [Op.lte]: filters.dateTo } : {}) };
  }
  if (filters.search) {
    const like = `%${String(filters.search).replace(/[%_\\]/g, '\\$&')}%`;
    where[Op.or] = [{ description: { [Op.like]: like } }, { product: { [Op.like]: like } }, { code: { [Op.like]: like } }, { fundingNote: { [Op.like]: like } }];
  }
  return where;
}

/** Totales VIGENTES del filtro en moneda base: total, por labor y por origen del dinero. */
async function totalsOf(where) {
  const vigentes = { ...where, kind: 'investment', status: 'confirmed' };
  const grouped = (column) =>
    CoffeeInvestment.findAll({
      where: vigentes,
      attributes: [column, [sequelize.fn('COUNT', sequelize.col('id')), 'count'], [sequelize.fn('SUM', sequelize.col('amount_base')), 'amountBase']],
      group: [column],
      raw: true,
    });
  const [byActivity, byFunding] = await Promise.all([grouped('activityType'), grouped('fundingSource')]);
  const shape = (key) => (r) => ({ [key]: r[key], count: Number(r.count), amountBase: money(r.amountBase) });
  const sorted = (rows) => rows.sort((a, b) => compareDecimal(b.amountBase, a.amountBase));
  return {
    count: byActivity.reduce((n, r) => n + Number(r.count), 0),
    amountBase: byActivity.reduce((acc, r) => addDecimal(acc, money(r.amountBase)), '0.00'),
    byActivity: sorted(byActivity.map(shape('activityType'))),
    byFunding: sorted(byFunding.map(shape('fundingSource'))),
  };
}

async function list(companyId, filters = {}) {
  const { page, limit, offset } = getPagination(filters);
  const where = whereOf(companyId, filters);
  const [{ rows, count }, totals] = await Promise.all([
    CoffeeInvestment.findAndCountAll({
      where,
      include: includes,
      order: [['investmentDate', filters.order === 'asc' ? 'ASC' : 'DESC'], ['createdAt', filters.order === 'asc' ? 'ASC' : 'DESC']],
      limit,
      offset,
      distinct: true,
    }),
    totalsOf(where),
  ]);
  return { rows: rows.map(serialize), meta: { ...buildPaginationMeta({ total: count, page, limit }), totals } };
}

async function getById(companyId, id) {
  return serialize(await findInCompany(CoffeeInvestment, companyId, id, { include: includes, notFoundMessage: NOT_FOUND }));
}

async function findLot(companyId, lotId, transaction) {
  if (!lotId) return null;
  const lot = await CoffeeLot.findOne({ where: tenantWhere(companyId, { id: lotId }), transaction });
  if (!lot) throw invalid('lotId', 'El lote no existe');
  if (lot.status === 'retired') throw invalid('lotId', `El lote ${lot.name} está retirado`);
  return lot;
}

function assertQuantity(quantity, unit) {
  const hasQuantity = quantity !== undefined && quantity !== null && quantity !== '';
  if (hasQuantity !== Boolean(unit)) throw invalid(hasQuantity ? 'unit' : 'quantity', 'La cantidad y la unidad van juntas');
  return hasQuantity ? normalizeDecimal(quantity, 3) : null;
}

/** Aviso si la inversión deja la cuenta en negativo a su fecha (no lo impide). */
async function negativeBalanceWarning(companyId, account, date, transaction) {
  const balance = await accountBalance(companyId, account, date, transaction);
  if (balance === null || compareDecimal(balance, '0') >= 0) return [];
  return [{ code: 'NEGATIVE_BALANCE', message: `La cuenta ${account.name} queda en ${balance} ${account.currencyCode} el ${date}. Si el dinero salió de otra fuente, elige ese origen.`, balance }];
}

/**
 * data: { lotId?, activityType, investmentDate?, description, product?, quantity?, unit?,
 *         fundingSource, financialAccountId?, fundingNote?, currencyCode?, amount, exchangeRate?, notes? }
 */
async function create(companyId, data, actor) {
  try {
    return await sequelize.transaction(async (transaction) => {
      const lot = await findLot(companyId, data.lotId, transaction);
      const quantity = assertQuantity(data.quantity, data.unit);

      const currentDay = await today(companyId, transaction);
      const investmentDate = data.investmentDate ?? currentDay;
      if (investmentDate > currentDay) throw invalid('investmentDate', 'La fecha no puede ser futura');

      let account = null;
      let currencyCode;
      if (data.fundingSource === 'account') {
        if (!data.financialAccountId) throw invalid('financialAccountId', 'Elige la cuenta de donde salió el dinero');
        account = await FinancialAccount.findOne({ where: tenantWhere(companyId, { id: data.financialAccountId }), transaction });
        if (!account) throw invalid('financialAccountId', 'La cuenta no existe en la empresa');
        if (!account.isActive) throw invalid('financialAccountId', `La cuenta ${account.name} está desactivada`);
        if (investmentDate < account.openingDate) {
          throw invalid('investmentDate', `La fecha es anterior al saldo inicial de ${account.name} (${account.openingDate}): para lo gastado antes, elige el origen «Nexoon antes de NexCore»`);
        }
        if (data.currencyCode && data.currencyCode !== account.currencyCode) {
          throw invalid('currencyCode', `La cuenta ${account.name} está en ${account.currencyCode}`);
        }
        currencyCode = account.currencyCode;
      } else {
        if (data.financialAccountId) throw invalid('financialAccountId', 'Solo se elige cuenta cuando el dinero sale de una cuenta de NexCore');
        if (data.fundingSource === 'loan' && !data.fundingNote) throw invalid('fundingNote', 'Escribe de quién es el préstamo');
        const { baseCurrency } = await currencyService.getBaseCurrency(companyId, transaction);
        currencyCode = data.currencyCode ?? baseCurrency;
        if (currencyCode !== baseCurrency) await currencyService.assertActiveCurrency(companyId, currencyCode, transaction);
      }

      const amount = normalizeDecimal(data.amount, 2);
      if (compareDecimal(amount, '0') <= 0) throw invalid('amount', 'El monto debe ser mayor que cero');
      const { exchangeRate, totalBase: amountBase } = await resolveRate(companyId, { currencyCode, date: investmentDate, total: amount, manualRate: data.exchangeRate });

      const code = await sequenceService.nextCode(companyId, INVESTMENT_SEQUENCE, INVESTMENT_PREFIX, transaction);
      const investment = await CoffeeInvestment.create(
        {
          companyId,
          code,
          kind: 'investment',
          lotId: lot?.id ?? null,
          activityType: data.activityType,
          investmentDate,
          description: data.description,
          product: data.product || null,
          quantity,
          unit: quantity ? data.unit : null,
          fundingSource: data.fundingSource,
          financialAccountId: account?.id ?? null,
          fundingNote: data.fundingNote || null,
          currencyCode,
          amount,
          exchangeRate,
          amountBase,
          notes: data.notes || null,
          status: 'confirmed',
          createdByUserId: actor.userId ?? null,
        },
        { transaction }
      );
      await audit.record({ ...actor, action: 'coffee_investment.created', entityType: 'coffee_investment', entityId: investment.id, newValues: snapshot(investment) }, transaction);
      const warnings = account ? await negativeBalanceWarning(companyId, account, investmentDate, transaction) : [];
      return { ...(await present(investment, transaction)), warnings };
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw AppError.conflict('El consecutivo de la inversión ya existe: inténtalo de nuevo');
    throw error;
  }
}

const EDITABLE = ['lotId', 'activityType', 'description', 'product', 'quantity', 'unit', 'fundingNote', 'notes'];

/** Corrige lo descriptivo (no el dinero). Solo inversiones vigentes. */
async function update(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const investment = await findInCompany(CoffeeInvestment, companyId, id, { lock: transaction.LOCK.UPDATE, transaction, notFoundMessage: NOT_FOUND });
    if (investment.kind === 'reversal') throw AppError.conflict('Un movimiento compensatorio no se edita');
    if (investment.status === 'void') throw AppError.conflict('La inversión está anulada');

    const values = {};
    if (data.lotId !== undefined) values.lotId = data.lotId ? (await findLot(companyId, data.lotId, transaction)).id : null;
    for (const field of ['activityType', 'description']) if (data[field] !== undefined) values[field] = data[field];
    for (const field of ['product', 'fundingNote', 'notes']) if (data[field] !== undefined) values[field] = data[field] || null;
    if (data.quantity !== undefined || data.unit !== undefined) {
      const quantity = assertQuantity(data.quantity !== undefined ? data.quantity : investment.quantity, data.unit !== undefined ? data.unit : investment.unit);
      values.quantity = quantity;
      values.unit = quantity ? (data.unit !== undefined ? data.unit : investment.unit) : null;
    }
    const fundingNote = values.fundingNote !== undefined ? values.fundingNote : investment.fundingNote;
    if (investment.fundingSource === 'loan' && !fundingNote) throw invalid('fundingNote', 'Escribe de quién es el préstamo');

    const before = snapshot(investment);
    await investment.update(values, { transaction });
    const after = snapshot(investment);
    const changed = EDITABLE.filter((f) => String(before[f] ?? '') !== String(after[f] ?? ''));
    if (changed.length) {
      await audit.record(
        {
          ...actor,
          action: 'coffee_investment.updated',
          entityType: 'coffee_investment',
          entityId: investment.id,
          oldValues: Object.fromEntries(changed.map((f) => [f, before[f]])),
          newValues: Object.fromEntries(changed.map((f) => [f, after[f]])),
        },
        transaction
      );
    }
    return present(investment, transaction);
  });
}

/** data: { reason }. Crea el compensatorio con la fecha de hoy. */
async function voidInvestment(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const investment = await findInCompany(CoffeeInvestment, companyId, id, { lock: transaction.LOCK.UPDATE, transaction, notFoundMessage: NOT_FOUND });
    if (investment.kind === 'reversal') throw AppError.conflict('Un movimiento compensatorio no se anula');
    if (investment.status === 'void') throw AppError.conflict('La inversión ya está anulada');

    const voidDate = await today(companyId, transaction);
    await investment.update({ status: 'void', voidReason: data.reason, voidedAt: new Date(), voidedByUserId: actor.userId ?? null }, { transaction });
    const reversal = await CoffeeInvestment.create(
      {
        companyId,
        kind: 'reversal',
        reversesInvestmentId: investment.id,
        lotId: investment.lotId,
        activityType: investment.activityType,
        investmentDate: voidDate,
        description: `Anulación de ${investment.code}: ${data.reason}`.slice(0, 300),
        fundingSource: investment.fundingSource,
        financialAccountId: investment.financialAccountId,
        fundingNote: investment.fundingNote,
        currencyCode: investment.currencyCode,
        amount: investment.amount,
        // Misma tasa del original: el compensatorio deshace exactamente lo mismo en moneda base.
        exchangeRate: investment.exchangeRate,
        amountBase: investment.amountBase,
        status: 'confirmed',
        createdByUserId: actor.userId ?? null,
      },
      { transaction }
    );
    await audit.record(
      {
        ...actor,
        action: 'coffee_investment.voided',
        entityType: 'coffee_investment',
        entityId: investment.id,
        oldValues: { status: 'confirmed' },
        newValues: { status: 'void', voidReason: data.reason, reversalId: reversal.id, reversalDate: voidDate },
      },
      transaction
    );
    return present(investment, transaction);
  });
}

module.exports = { list, getById, create, update, voidInvestment };
