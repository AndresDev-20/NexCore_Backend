'use strict';

/**
 * Vínculos de los documentos (Fase 21, tarea 21.2): cliente, proyecto,
 * contrato, cuenta por cobrar, cuenta por pagar, pago y tarea. Un documento
 * puede tener varios a la vez (p. ej. cliente + proyecto + contrato).
 * - RESTRICT: un registro con documentos no se borra sin desvincularlos.
 * - task_id SET NULL: al eliminar una tarea, sus adjuntos conservan el
 *   proyecto (que se completa solo al adjuntar a una tarea).
 */
const LINKS = [
  ['client_id', 'clients', 'RESTRICT'],
  ['project_id', 'projects', 'RESTRICT'],
  ['contract_id', 'contracts', 'RESTRICT'],
  ['receivable_id', 'receivables', 'RESTRICT'],
  ['payable_id', 'payables', 'RESTRICT'],
  ['payment_id', 'payments', 'RESTRICT'],
  ['task_id', 'tasks', 'SET NULL'],
];

module.exports = {
  async up(queryInterface, Sequelize) {
    const added = [];
    try {
      for (const [column, table, onDelete] of LINKS) {
        await queryInterface.addColumn('documents', column, {
          type: Sequelize.UUID,
          allowNull: true,
          references: { model: table, key: 'id' },
          onUpdate: 'CASCADE',
          onDelete,
        });
        added.push(column);
        await queryInterface.addIndex('documents', ['company_id', column], { name: `documents_${column}_idx` });
      }
    } catch (error) {
      for (const column of added.reverse()) {
        await queryInterface.removeIndex('documents', `documents_${column}_idx`).catch(() => {});
        await queryInterface.removeColumn('documents', column).catch(() => {});
      }
      throw error;
    }
  },

  async down(queryInterface) {
    for (const [column] of [...LINKS].reverse()) {
      await queryInterface.removeIndex('documents', `documents_${column}_idx`).catch(() => {});
      await queryInterface.removeColumn('documents', column);
    }
  },
};
