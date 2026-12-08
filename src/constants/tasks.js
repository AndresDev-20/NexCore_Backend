'use strict';

/** Valores permitidos del módulo Tareas (Fase 19). */

/** pending → in_progress → in_review → done; cualquiera → cancelled. Se puede reabrir. */
const TASK_STATUSES = ['pending', 'in_progress', 'in_review', 'done', 'cancelled'];

/** Estados "cerrados": no cuentan como vencidas. */
const CLOSED_TASK_STATUSES = ['done', 'cancelled'];

const TASK_PRIORITIES = ['low', 'medium', 'high', 'urgent'];

/** Separación entre posiciones del tablero (deja huecos para insertar). */
const POSITION_STEP = 1000;

module.exports = { TASK_STATUSES, CLOSED_TASK_STATUSES, TASK_PRIORITIES, POSITION_STEP };
