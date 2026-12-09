'use strict';

/**
 * Pagos de prueba directos en la base (Fase 32, 32.2): la utilidad cuenta lo
 * cobrado y lo pagado, así que las pruebas que crean cuentas con el modelo
 * necesitan también su pago. `payInFull` paga el total de una cuenta por
 * cobrar (incoming) o por pagar (outgoing) en COP, tasa 1, en `date`.
 */
const { randomUUID } = require('node:crypto');
const { FinancialAccount, Payment, PaymentAllocation } = require('../../src/api/models');

const created = { payments: [], accounts: [] };
let account;

async function accountOf(companyId) {
  if (account && account.companyId === companyId) return account;
  account = await FinancialAccount.create({ companyId, name: `Banco pruebas ${randomUUID().slice(0, 6)}`, type: 'bank', currencyCode: 'COP', openingDate: '2020-01-01' });
  created.accounts.push(account.id);
  return account;
}

async function payInFull(doc, date) {
  const incoming = Boolean(doc.clientId);
  const bank = await accountOf(doc.companyId);
  const payment = await Payment.create({
    companyId: doc.companyId,
    code: `PT-${randomUUID().slice(0, 8)}`,
    direction: incoming ? 'incoming' : 'outgoing',
    ...(incoming ? { clientId: doc.clientId } : { vendorId: doc.vendorId }),
    financialAccountId: bank.id,
    currencyCode: 'COP',
    paymentDate: date,
    amount: doc.total,
    amountAllocated: doc.total,
    exchangeRate: '1.000000',
    amountBase: doc.total,
    status: 'confirmed',
  });
  await PaymentAllocation.create({
    companyId: doc.companyId,
    paymentId: payment.id,
    ...(incoming ? { receivableId: doc.id } : { payableId: doc.id }),
    kind: 'cash',
    amount: doc.total,
    exchangeRate: '1.000000',
    amountPayment: doc.total,
    status: 'active',
  });
  await doc.update({ amountPaid: doc.total, status: 'paid' });
  created.payments.push(payment.id);
  return payment;
}

/** Borra los pagos y cuentas creados (antes de borrar las cuentas por cobrar o pagar). */
async function removePayments() {
  await PaymentAllocation.destroy({ where: { paymentId: created.payments } });
  await Payment.destroy({ where: { id: created.payments } });
  await FinancialAccount.destroy({ where: { id: created.accounts } });
  created.payments = [];
  created.accounts = [];
  account = null;
}

module.exports = { payInFull, removePayments };
