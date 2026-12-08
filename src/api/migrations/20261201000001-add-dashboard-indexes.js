'use strict';

/**
 * Índices para el dashboard (Fase 25, tarea 25.5). Medidos con 20 000 cuentas
 * por cobrar, 20 000 por pagar, 32 000 pagos y 50 000 registros de auditoría.
 *
 * - payments: el saldo de las cuentas suma TODOS los pagos hasta una fecha. El
 *   índice (company_id, financial_account_id, payment_date) obligaba a leer
 *   cada fila completa; la versión extendida con status, direction y amount
 *   resuelve la suma solo con el índice (≈ 220 ms → 90 ms). La reemplaza: el
 *   libro de una cuenta sigue usando el mismo prefijo, y la clave foránea de
 *   financial_account_id tiene su propio índice.
 * - payment_allocations: las retenciones del período se buscaban recorriendo
 *   todas las asignaciones de la empresa; son pocas, y con (company_id, kind,
 *   status) se encuentran directo (≈ 135 ms → 3 ms).
 * - audit_logs: la actividad reciente pide las últimas filas de una empresa
 *   (company_id, ORDER BY seq DESC). Con varias empresas, sin este índice
 *   habría que ordenar toda la bitácora.
 */
module.exports = {
  async up(queryInterface) {
    await queryInterface.addIndex('payments', ['company_id', 'financial_account_id', 'payment_date', 'status', 'direction', 'amount'], {
      name: 'payments_account_balance_idx',
    });
    await queryInterface.removeIndex('payments', 'payments_account_date_idx');
    await queryInterface.addIndex('payment_allocations', ['company_id', 'kind', 'status'], { name: 'payment_allocations_kind_idx' });
    await queryInterface.addIndex('audit_logs', ['company_id', 'seq'], { name: 'audit_logs_company_seq_idx' });
  },

  async down(queryInterface) {
    await queryInterface.removeIndex('audit_logs', 'audit_logs_company_seq_idx');
    await queryInterface.removeIndex('payment_allocations', 'payment_allocations_kind_idx');
    await queryInterface.addIndex('payments', ['company_id', 'financial_account_id', 'payment_date'], { name: 'payments_account_date_idx' });
    await queryInterface.removeIndex('payments', 'payments_account_balance_idx');
  },
};
