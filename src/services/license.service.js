'use strict';

/**
 * Licencias (Fase 23, tarea 23.3). Contrato v1: docs/integrations/LICENSING_CONTRACT.md.
 *
 * Reglas:
 * - Una licencia es de un tenant de una instalación activa de un producto
 *   activo, y de un cliente (el del tenant; si el tenant aún no tiene, se le
 *   asigna). Un tenant tiene a lo sumo una licencia no cancelada.
 * - De PRUEBA: plan del manifiesto vigente, hasta `trialEndsOn` (por defecto,
 *   hoy + trialDays del manifiesto). Sin contrato ni cobros.
 * - PAGA: con un precio activo del producto. En la misma transacción se usa
 *   el contrato indicado (del mismo cliente, abierto) o se crea uno de
 *   suscripción ya activo, y se crea su servicio recurrente con el precio:
 *   ese servicio genera las cuentas por cobrar (nunca se registra un pago).
 * - Cambiar de plan: el plan nuevo rige de inmediato en el producto. El cobro
 *   cambia desde el próximo período sin cobrar: si el servicio aún no cobró
 *   nada, se actualiza; si ya cobró, termina el día anterior a su próximo
 *   período y empieza uno nuevo con el precio nuevo (sin cobrar dos veces ni
 *   prorratear).
 * - Suspender (con motivo) no detiene los cobros: es una decisión sobre el
 *   uso. Reactivar vuelve a `active` (paga) o a `trial` (si la prueba no ha
 *   vencido). Cancelar es final y termina el servicio recurrente; el contrato
 *   se gestiona en Contratos.
 * - Estado efectivo (lo que viaja en el token): una prueba vencida o un
 *   `past_due` con la gracia vencida se informan como `suspended` aunque el
 *   proceso automático (23.4) aún no los haya cambiado.
 * - Todo queda en el historial de la licencia y en la auditoría, y cada
 *   cambio avisa al producto por webhook (23.4).
 */
const { Op } = require('sequelize');
const AppError = require('../utils/AppError');
const {
  sequelize,
  Client,
  Contract,
  License,
  LicenseEvent,
  Product,
  ProductInstallation,
  ProductManifest,
  ProductPlan,
  ProductTenant,
  RecurringService,
  User,
} = require('../api/models');
const { tenantWhere, findInCompany } = require('../utils/tenant');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { addDays } = require('../utils/dates');
const { addDecimal } = require('../utils/decimal');
const { FINAL_CONTRACT_STATUSES } = require('../constants/contracts');
const { PLAN_LABELS } = require('../constants/products');
const config = require('../config/env');
const manifests = require('./product-manifest.service');
const contractService = require('./contract.service');
const recurringServices = require('./recurring-service.service');
const signing = require('./license-signing.service');
const webhooks = require('./license-webhook.service');
const audit = require('./audit.service');
const { today, invalid } = require('./finance-document.helpers');

const FIELDS = [
  'tenantId', 'clientId', 'planCode', 'productPlanId', 'contractId', 'recurringServiceId', 'status', 'statusSource', 'startsOn', 'trialEndsOn',
  'graceUntil', 'suspendedReason', 'cancelledOn', 'cancellationReason', 'notes',
];
const NOT_FOUND = 'Licencia no encontrada';

/* ------------------------------ estado ------------------------------ */

/** Estado que ve el producto hoy (prueba o gracia vencidas = suspendida). */
function effectiveStatus(license, day) {
  if (license.status === 'trial' && license.trialEndsOn && license.trialEndsOn < day) return 'suspended';
  if (license.status === 'past_due' && license.graceUntil && license.graceUntil < day) return 'suspended';
  return license.status;
}

/** Hasta cuándo vale: fin de la prueba, fin del contrato o fecha de cancelación (null = indefinida). */
function validUntilOf(license, contract) {
  if (license.status === 'cancelled') return license.cancelledOn;
  if (!license.recurringServiceId) return license.trialEndsOn;
  return contract?.endDate ?? null;
}

/* ------------------------------ formato ------------------------------ */

const include = [
  { model: Product, as: 'product', attributes: ['id', 'code', 'name', 'status', 'currentManifestId'] },
  { model: ProductInstallation, as: 'installation', attributes: ['id', 'name', 'tenancy', 'environment', 'status', 'manifestId'] },
  { model: ProductTenant, as: 'tenant', attributes: ['id', 'tenantRef', 'usage', 'usageReportedAt'] },
  { model: Client, as: 'client', attributes: ['id', 'name'] },
  { model: ProductPlan, as: 'price', attributes: ['id', 'planCode', 'billingCycle', 'currencyCode', 'subtotal', 'taxAmount'] },
  { model: Contract, as: 'contract', attributes: ['id', 'code', 'title', 'status', 'startDate', 'endDate'] },
  {
    model: RecurringService,
    as: 'recurringService',
    attributes: ['id', 'name', 'status', 'subtotal', 'taxAmount', 'currencyCode', 'billingCycle', 'startDate', 'endDate', 'nextBillingDate'],
  },
];

function serialize(license, day, extra = {}) {
  const service = license.recurringService;
  const price = license.price;
  return {
    id: license.id,
    product: license.product ? { id: license.product.id, code: license.product.code, name: license.product.name } : null,
    installation: license.installation
      ? { id: license.installation.id, name: license.installation.name, tenancy: license.installation.tenancy, environment: license.installation.environment, status: license.installation.status }
      : null,
    tenant: license.tenant ? { id: license.tenant.id, tenantRef: license.tenant.tenantRef } : null,
    client: license.client ? { id: license.client.id, name: license.client.name } : null,
    planCode: license.planCode,
    status: license.status,
    effectiveStatus: effectiveStatus(license, day),
    statusSource: license.statusSource,
    isTrial: !license.recurringServiceId,
    startsOn: license.startsOn,
    trialEndsOn: license.trialEndsOn,
    graceUntil: license.graceUntil,
    validUntil: validUntilOf(license, license.contract),
    suspendedReason: license.suspendedReason,
    cancelledOn: license.cancelledOn,
    cancellationReason: license.cancellationReason,
    price: price
      ? { id: price.id, billingCycle: price.billingCycle, currencyCode: price.currencyCode, subtotal: price.subtotal, taxAmount: price.taxAmount, total: addDecimal(price.subtotal, price.taxAmount) }
      : null,
    contract: license.contract ? { id: license.contract.id, code: license.contract.code, title: license.contract.title, status: license.contract.status } : null,
    recurringService: service
      ? {
          id: service.id,
          name: service.name,
          status: service.status,
          currencyCode: service.currencyCode,
          billingCycle: service.billingCycle,
          total: addDecimal(service.subtotal, service.taxAmount),
          startDate: service.startDate,
          endDate: service.endDate,
          nextBillingDate: service.nextBillingDate,
        }
      : null,
    notes: license.notes,
    ...extra,
    createdAt: license.createdAt,
    updatedAt: license.updatedAt,
  };
}

const snapshot = (license) => Object.fromEntries(FIELDS.map((f) => [f, license[f] ?? null]));

/* ------------------------------ apoyo ------------------------------ */

async function manifestContent(id, transaction) {
  if (!id) return null;
  const row = await ProductManifest.findByPk(id, { attributes: ['content'], transaction });
  return row?.content ?? null;
}

/**
 * Funcionalidades y límites del plan: los del manifiesto de la instalación
 * (lo que ese despliegue conoce) o, si no lo declara, los del manifiesto vigente.
 */
async function resolvedPlanFor(license, transaction) {
  const own = await manifestContent(license.installation?.manifestId, transaction);
  const fromOwn = manifests.resolvePlan(own, license.planCode);
  if (fromOwn) return fromOwn;
  const current = await manifestContent(license.product?.currentManifestId, transaction);
  return manifests.resolvePlan(current, license.planCode) ?? { code: license.planCode, name: PLAN_LABELS[license.planCode], features: [], limits: {} };
}

/** Precio activo del producto cuyo plan está en el manifiesto vigente. */
async function loadPrice(companyId, product, priceId, transaction) {
  const price = await ProductPlan.findOne({ where: { companyId, productId: product.id, id: priceId }, transaction });
  if (!price) throw invalid('priceId', 'El precio no existe en este producto');
  if (!price.isActive) throw invalid('priceId', 'El precio está inactivo');
  const manifest = await manifestContent(product.currentManifestId, transaction);
  const plan = manifest?.plans?.[price.planCode];
  if (!plan) throw invalid('priceId', 'El plan de ese precio ya no está en el manifiesto vigente del producto');
  return { price, planName: plan.name };
}

async function recordEvent(license, event, { fromStatus = null, fromPlan = null, reason = null, details = null }, actor, transaction) {
  await LicenseEvent.create(
    {
      companyId: license.companyId,
      licenseId: license.id,
      event,
      fromStatus,
      toStatus: license.status,
      fromPlan,
      toPlan: license.planCode,
      reason,
      details,
      userId: actor?.userId ?? null,
      occurredAt: new Date(),
    },
    { transaction }
  );
}

const lockLicense = (companyId, id, transaction) => findInCompany(License, companyId, id, { transaction, lock: transaction.LOCK.UPDATE, notFoundMessage: NOT_FOUND });

/** Avisa al producto (webhook) que cambió la licencia de un tenant. */
async function notifyProduct(license, transaction) {
  const tenant = await ProductTenant.findByPk(license.tenantId, { attributes: ['tenantRef'], transaction });
  await webhooks.enqueue({ companyId: license.companyId, installationId: license.installationId, licenseId: license.id, tenantRef: tenant.tenantRef }, transaction);
}

/** Marca los servicios recurrentes que cobra una licencia (para seguir sus cobros vencidos). */
const linkServices = (license, serviceIds, transaction) => RecurringService.update({ licenseId: license.id }, { where: { id: serviceIds.filter(Boolean) }, transaction });

/**
 * Contrato y servicio recurrente de una licencia paga (dentro de la transacción).
 * Devuelve { contractId, recurringServiceId }.
 */
async function createBilling(companyId, { product, installation, tenant, clientId, price, planName, startDate, contractId }, actor, transaction) {
  let contract;
  if (contractId) {
    contract = await findInCompany(Contract, companyId, contractId, { transaction, lock: transaction.LOCK.UPDATE, notFoundMessage: 'Contrato no encontrado' });
    if (contract.clientId !== clientId) throw invalid('contractId', 'El contrato es de otro cliente');
    if (FINAL_CONTRACT_STATUSES.includes(contract.status)) throw invalid('contractId', 'El contrato está terminado o cancelado');
  } else {
    const label = installation.tenancy === 'single' ? installation.name : `${installation.name} / ${tenant.tenantRef}`;
    const created = await contractService.create(
      companyId,
      { clientId, title: `Suscripción ${product.name} · ${label}`.slice(0, 200), type: 'subscription', startDate },
      actor,
      { transaction }
    );
    await contractService.changeStatus(companyId, created.id, { status: 'active' }, actor, { transaction });
    contract = { id: created.id };
  }
  const service = await recurringServices.create(
    companyId,
    contract.id,
    {
      name: `${product.name} · Plan ${planName}`.slice(0, 150),
      categoryId: price.categoryId,
      subtotal: price.subtotal,
      taxAmount: price.taxAmount,
      currencyCode: price.currencyCode,
      billingCycle: price.billingCycle,
      startDate,
    },
    actor,
    { transaction }
  );
  return { contractId: contract.id, recurringServiceId: service.id };
}

/* ------------------------------ consultas ------------------------------ */

/**
 * Listado. Por defecto las no canceladas (`status` filtra uno; `all` = todas).
 * Filtros: productId, installationId, clientId, search (cliente o tenant).
 */
async function list(companyId, filters) {
  const { page, limit, offset } = getPagination(filters);
  const day = await today(companyId);
  const where = tenantWhere(companyId);
  if (filters.status && filters.status !== 'all') where.status = filters.status;
  else if (!filters.status) where.status = { [Op.ne]: 'cancelled' };
  for (const field of ['productId', 'installationId', 'clientId']) if (filters[field]) where[field] = filters[field];
  if (filters.search) {
    const term = `%${filters.search}%`;
    where[Op.or] = [{ '$client.name$': { [Op.like]: term } }, { '$tenant.tenant_ref$': { [Op.like]: term } }];
  }
  const { rows, count } = await License.findAndCountAll({
    where,
    include,
    order: [[{ model: Client, as: 'client' }, 'name', 'ASC'], ['createdAt', 'DESC']],
    limit,
    offset,
    subQuery: false,
  });
  return { rows: rows.map((r) => serialize(r, day)), meta: buildPaginationMeta({ total: count, page, limit }) };
}

/** Detalle con funcionalidades y límites del plan, uso reportado e historial. */
async function getById(companyId, id, transaction) {
  const license = await findInCompany(License, companyId, id, { include, notFoundMessage: NOT_FOUND, transaction });
  const day = await today(companyId, transaction);
  const plan = await resolvedPlanFor(license, transaction);
  const events = await LicenseEvent.findAll({
    where: { licenseId: license.id },
    include: [{ model: User, as: 'user', attributes: ['id', 'fullName'] }],
    order: [['occurredAt', 'DESC']],
    transaction,
  });
  return serialize(license, day, {
    plan: { code: plan.code, name: plan.name, features: plan.features, limits: plan.limits },
    usage: license.tenant ? { values: license.tenant.usage ?? null, reportedAt: license.tenant.usageReportedAt } : null,
    events: events.map((e) => ({
      id: e.id,
      event: e.event,
      fromStatus: e.fromStatus,
      toStatus: e.toStatus,
      fromPlan: e.fromPlan,
      toPlan: e.toPlan,
      reason: e.reason,
      details: e.details,
      user: e.user ? { id: e.user.id, fullName: e.user.fullName } : null,
      occurredAt: e.occurredAt,
    })),
  });
}

/* ------------------------------ cambios ------------------------------ */

/**
 * Activa una licencia para un tenant.
 * data: { tenantId, clientId?, mode: 'trial' | 'paid', planCode? (prueba), trialEndsOn?,
 *         priceId? (paga), startDate?, contractId?, notes? }
 */
async function activate(companyId, data, actor) {
  const id = await sequelize.transaction(async (transaction) => {
    const tenant = await findInCompany(ProductTenant, companyId, data.tenantId, { transaction, lock: transaction.LOCK.UPDATE, notFoundMessage: 'Tenant no encontrado' });
    const installation = await ProductInstallation.findByPk(tenant.installationId, { transaction, lock: transaction.LOCK.UPDATE });
    const product = await Product.findByPk(installation.productId, { transaction });
    if (installation.status !== 'active') throw AppError.conflict('La instalación está revocada: no admite licencias nuevas');
    if (product.status !== 'active') throw AppError.conflict('El producto está retirado: no admite licencias nuevas');
    const open = await License.findOne({ where: { tenantId: tenant.id, status: { [Op.ne]: 'cancelled' } }, transaction });
    if (open) throw AppError.conflict('Este tenant ya tiene una licencia vigente: cámbiale el plan o cancélala primero');

    // Cliente: el del tenant, o el indicado (que pasa a ser el del tenant).
    if (tenant.clientId && data.clientId && data.clientId !== tenant.clientId) {
      throw invalid('clientId', 'El tenant ya pertenece a otro cliente');
    }
    const clientId = tenant.clientId ?? data.clientId;
    if (!clientId) throw invalid('clientId', 'Indica de qué cliente es este tenant');
    const client = await Client.findOne({ where: tenantWhere(companyId, { id: clientId }), transaction });
    if (!client) throw invalid('clientId', 'El cliente no existe en la empresa');
    if (client.archivedAt) throw invalid('clientId', 'El cliente está archivado');
    if (!tenant.clientId) {
      await tenant.update({ clientId }, { transaction });
      if (installation.tenancy === 'single' && !installation.clientId) await installation.update({ clientId }, { transaction });
    }

    const day = await today(companyId, transaction);
    const values = { companyId, productId: product.id, installationId: installation.id, tenantId: tenant.id, clientId, statusSource: 'manual', notes: data.notes ?? null };

    if (data.mode === 'trial') {
      const manifest = await manifestContent(product.currentManifestId, transaction);
      if (!manifest) throw invalid('planCode', 'El producto aún no tiene manifiesto');
      if (!manifest.plans[data.planCode]) throw invalid('planCode', `El manifiesto vigente no declara el plan "${data.planCode}"`);
      const trialEndsOn = data.trialEndsOn ?? (manifest.trialDays > 0 ? addDays(day, manifest.trialDays) : null);
      if (!trialEndsOn) throw invalid('trialEndsOn', 'El producto no tiene días de prueba: indica hasta cuándo va la prueba');
      if (trialEndsOn < day) throw invalid('trialEndsOn', 'La prueba no puede terminar antes de hoy');
      Object.assign(values, { planCode: data.planCode, status: 'trial', startsOn: day, trialEndsOn });
    } else {
      const { price, planName } = await loadPrice(companyId, product, data.priceId, transaction);
      const startDate = data.startDate ?? day;
      const billing = await createBilling(companyId, { product, installation, tenant, clientId, price, planName, startDate, contractId: data.contractId }, actor, transaction);
      Object.assign(values, { planCode: price.planCode, productPlanId: price.id, ...billing, status: 'active', startsOn: startDate });
    }

    const license = await License.create(values, { transaction });
    await linkServices(license, [license.recurringServiceId], transaction);
    await recordEvent(license, license.status === 'trial' ? 'trial_started' : 'activated', { details: { priceId: license.productPlanId } }, actor, transaction);
    await audit.record({ ...actor, action: 'license.activated', entityType: 'license', entityId: license.id, newValues: snapshot(license) }, transaction);
    await notifyProduct(license, transaction);
    return license.id;
  });
  return getById(companyId, id);
}

/** Convierte una prueba (o una suspendida sin cobros) en licencia paga. data: { priceId, startDate?, contractId? } */
async function subscribe(companyId, id, data, actor) {
  await sequelize.transaction(async (transaction) => {
    const license = await lockLicense(companyId, id, transaction);
    if (license.status === 'cancelled') throw AppError.conflict('La licencia está cancelada');
    if (license.recurringServiceId) throw AppError.conflict('La licencia ya es paga: para cambiar el precio usa «cambiar plan»');
    const product = await Product.findByPk(license.productId, { transaction });
    if (product.status !== 'active') throw AppError.conflict('El producto está retirado');
    const installation = await ProductInstallation.findByPk(license.installationId, { transaction });
    const tenant = await ProductTenant.findByPk(license.tenantId, { transaction });
    const before = snapshot(license);

    const { price, planName } = await loadPrice(companyId, product, data.priceId, transaction);
    const startDate = data.startDate ?? (await today(companyId, transaction));
    const billing = await createBilling(companyId, { product, installation, tenant, clientId: license.clientId, price, planName, startDate, contractId: data.contractId }, actor, transaction);
    await license.update(
      { ...billing, planCode: price.planCode, productPlanId: price.id, status: 'active', statusSource: 'manual', trialEndsOn: null, suspendedReason: null, graceUntil: null },
      { transaction }
    );
    await linkServices(license, [billing.recurringServiceId], transaction);
    await recordEvent(license, 'subscribed', { fromStatus: before.status, fromPlan: before.planCode, details: { priceId: price.id, startDate } }, actor, transaction);
    await audit.record({ ...actor, action: 'license.subscribed', entityType: 'license', entityId: license.id, ...audit.diffValues(before, snapshot(license)) }, transaction);
    await notifyProduct(license, transaction);
  });
  return getById(companyId, id);
}

/**
 * Cambia el plan. Paga: data.priceId (precio nuevo del mismo producto).
 * De prueba: data.planCode (plan del manifiesto vigente).
 */
async function changePlan(companyId, id, data, actor) {
  await sequelize.transaction(async (transaction) => {
    const license = await lockLicense(companyId, id, transaction);
    if (license.status === 'cancelled') throw AppError.conflict('La licencia está cancelada');
    const product = await Product.findByPk(license.productId, { transaction });
    const before = snapshot(license);

    if (!license.recurringServiceId) {
      if (!data.planCode) throw invalid('planCode', 'Una licencia de prueba cambia de plan sin precio: indica el plan');
      const manifest = await manifestContent(product.currentManifestId, transaction);
      if (!manifest?.plans?.[data.planCode]) throw invalid('planCode', `El manifiesto vigente no declara el plan "${data.planCode}"`);
      if (data.planCode === license.planCode) throw AppError.conflict('La licencia ya tiene ese plan');
      await license.update({ planCode: data.planCode }, { transaction });
      await recordEvent(license, 'plan_changed', { fromStatus: before.status, fromPlan: before.planCode }, actor, transaction);
    } else {
      if (!data.priceId) throw invalid('priceId', 'Elige el precio del plan nuevo');
      if (data.priceId === license.productPlanId) throw AppError.conflict('La licencia ya se cobra con ese precio');
      const { price, planName } = await loadPrice(companyId, product, data.priceId, transaction);
      const service = await RecurringService.findByPk(license.recurringServiceId, { transaction, lock: transaction.LOCK.UPDATE });
      if (service.status === 'ended' || !service.nextBillingDate) throw AppError.conflict('El servicio recurrente de la licencia ya terminó: no hay períodos por cobrar');

      const billing = {
        name: `${product.name} · Plan ${planName}`.slice(0, 150),
        categoryId: price.categoryId,
        subtotal: price.subtotal,
        taxAmount: price.taxAmount,
        currencyCode: price.currencyCode,
        billingCycle: price.billingCycle,
      };
      let effectiveDate;
      let recurringServiceId = service.id;
      if (service.nextPeriodIndex === 0) {
        // Aún no se cobró nada: se actualiza el mismo servicio.
        effectiveDate = service.startDate;
        await recurringServices.update(companyId, service.id, billing, actor, { transaction });
      } else {
        // Ya cobró: termina antes de su próximo período y empieza uno nuevo ese día.
        effectiveDate = service.nextBillingDate;
        await recurringServices.update(companyId, service.id, { endDate: addDays(effectiveDate, -1) }, actor, { transaction });
        const created = await recurringServices.create(companyId, service.contractId, { ...billing, startDate: effectiveDate }, actor, { transaction });
        recurringServiceId = created.id;
      }
      await license.update({ planCode: price.planCode, productPlanId: price.id, recurringServiceId }, { transaction });
      await linkServices(license, [recurringServiceId], transaction);
      await recordEvent(
        license,
        'plan_changed',
        { fromStatus: before.status, fromPlan: before.planCode, details: { fromPriceId: before.productPlanId, toPriceId: price.id, billingFrom: effectiveDate } },
        actor,
        transaction
      );
    }
    await audit.record({ ...actor, action: 'license.plan_changed', entityType: 'license', entityId: license.id, ...audit.diffValues(before, snapshot(license)) }, transaction);
    await notifyProduct(license, transaction);
  });
  return getById(companyId, id);
}

/** Suspende (decisión de Nexoon). data: { reason }. No detiene los cobros. */
async function suspend(companyId, id, { reason }, actor) {
  await sequelize.transaction(async (transaction) => {
    const license = await lockLicense(companyId, id, transaction);
    if (!['trial', 'active', 'past_due'].includes(license.status)) throw AppError.conflict('Solo se suspende una licencia de prueba, activa o con pago vencido');
    const before = snapshot(license);
    await license.update({ status: 'suspended', statusSource: 'manual', suspendedReason: reason, graceUntil: null }, { transaction });
    await recordEvent(license, 'suspended', { fromStatus: before.status, fromPlan: before.planCode, reason }, actor, transaction);
    await audit.record({ ...actor, action: 'license.suspended', entityType: 'license', entityId: license.id, ...audit.diffValues(before, snapshot(license)) }, transaction);
    await notifyProduct(license, transaction);
  });
  return getById(companyId, id);
}

/** Reactiva una suspendida: paga → active; de prueba → trial (si no venció). data: { reason? } */
async function reactivate(companyId, id, { reason } = {}, actor) {
  await sequelize.transaction(async (transaction) => {
    const license = await lockLicense(companyId, id, transaction);
    if (license.status !== 'suspended') throw AppError.conflict('Solo se reactiva una licencia suspendida');
    const day = await today(companyId, transaction);
    let status = 'active';
    if (!license.recurringServiceId) {
      if (!license.trialEndsOn || license.trialEndsOn < day) throw AppError.conflict('La prueba ya venció: para reactivarla, suscríbela a un plan pago');
      status = 'trial';
    }
    const before = snapshot(license);
    await license.update({ status, statusSource: 'manual', suspendedReason: null }, { transaction });
    await recordEvent(license, 'reactivated', { fromStatus: before.status, fromPlan: before.planCode, reason: reason ?? null }, actor, transaction);
    await audit.record({ ...actor, action: 'license.reactivated', entityType: 'license', entityId: license.id, ...audit.diffValues(before, snapshot(license)) }, transaction);
    await notifyProduct(license, transaction);
  });
  return getById(companyId, id);
}

/** Cancela (final) y termina su servicio recurrente. data: { reason, date? } */
async function cancel(companyId, id, { reason, date }, actor) {
  await sequelize.transaction(async (transaction) => {
    const license = await lockLicense(companyId, id, transaction);
    if (license.status === 'cancelled') throw AppError.conflict('La licencia ya está cancelada');
    const day = date ?? (await today(companyId, transaction));
    if (day < license.startsOn) throw invalid('date', 'La cancelación no puede ser anterior al inicio de la licencia');
    const before = snapshot(license);
    if (license.recurringServiceId) {
      const service = await RecurringService.findByPk(license.recurringServiceId, { transaction });
      const contract = await Contract.findByPk(service.contractId, { transaction });
      if (service.status !== 'ended' && !FINAL_CONTRACT_STATUSES.includes(contract.status)) {
        await recurringServices.changeStatus(companyId, service.id, { status: 'ended', date: day }, actor, { transaction });
      }
    }
    await license.update({ status: 'cancelled', statusSource: 'manual', cancelledOn: day, cancellationReason: reason, graceUntil: null, suspendedReason: null }, { transaction });
    await recordEvent(license, 'cancelled', { fromStatus: before.status, fromPlan: before.planCode, reason }, actor, transaction);
    await audit.record({ ...actor, action: 'license.cancelled', entityType: 'license', entityId: license.id, ...audit.diffValues(before, snapshot(license)) }, transaction);
    await notifyProduct(license, transaction);
  });
  return getById(companyId, id);
}

/* ------------------------------ token para el producto ------------------------------ */

/**
 * GET /integrations/licenses: licencias de los tenants de la instalación,
 * firmadas (contrato, sección 5). Por tenant: la no cancelada o, si no hay,
 * la última cancelada (el producto debe pasar a solo lectura).
 */
async function tokenFor(installation) {
  const companyId = installation.companyId;
  const day = await today(companyId);
  const rows = await License.findAll({
    where: { installationId: installation.id },
    include: [
      { model: ProductTenant, as: 'tenant', attributes: ['id', 'tenantRef'] },
      { model: Client, as: 'client', attributes: ['id', 'name'] },
      { model: Contract, as: 'contract', attributes: ['id', 'endDate'] },
    ],
    order: [['createdAt', 'DESC']],
  });
  const byTenant = new Map();
  for (const license of rows) {
    const current = byTenant.get(license.tenantId);
    if (!current || (current.status === 'cancelled' && license.status !== 'cancelled')) byTenant.set(license.tenantId, license);
  }

  const own = await manifestContent(installation.manifestId);
  const current = await manifestContent(installation.product?.currentManifestId);
  const licenses = [...byTenant.values()]
    .sort((a, b) => a.tenant.tenantRef.localeCompare(b.tenant.tenantRef))
    .map((license) => {
      const plan = manifests.resolvePlan(own, license.planCode) ?? manifests.resolvePlan(current, license.planCode) ?? { features: [], limits: {} };
      return {
        tenantRef: license.tenant.tenantRef,
        clientName: license.client.name,
        plan: license.planCode,
        status: effectiveStatus(license, day),
        features: plan.features,
        limits: plan.limits,
        validUntil: validUntilOf(license, license.contract),
        graceUntil: license.graceUntil,
      };
    });

  const iat = Math.floor(Date.now() / 1000);
  const token = signing.signToken({
    iss: config.licensing.issuer,
    aud: installation.product.code,
    sub: installation.id,
    iat,
    exp: iat + config.licensing.tokenTtlHours * 3600,
    licenses,
  });
  return { token };
}

module.exports = { list, getById, activate, subscribe, changePlan, suspend, reactivate, cancel, tokenFor, effectiveStatus, recordEvent, notifyProduct, snapshot };
