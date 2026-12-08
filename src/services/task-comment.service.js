'use strict';

/**
 * Comentarios de tareas (Fase 19, tarea 19.2).
 *
 * Reglas:
 * - Comenta quien puede ver la tarea (tasks.read y acceso a su proyecto).
 * - Solo el autor edita su comentario (queda marcado como editado).
 * - Elimina el autor, o quien tiene tasks.delete (moderación).
 * - Todo queda en auditoría (el texto anterior en las ediciones y eliminaciones).
 */
const AppError = require('../utils/AppError');
const { sequelize, TaskComment, User } = require('../api/models');
const { findInCompany } = require('../utils/tenant');
const { findVisibleTask } = require('./task.service');
const audit = require('./audit.service');
const notifications = require('./notification.service');

const include = [{ model: User, as: 'author', attributes: ['id', 'fullName'], paranoid: false }];
const NOT_FOUND = 'Comentario no encontrado';

const serialize = (comment, actor) => ({
  id: comment.id,
  taskId: comment.taskId,
  author: comment.author ? { id: comment.author.id, fullName: comment.author.fullName } : null,
  body: comment.body,
  editedAt: comment.editedAt,
  createdAt: comment.createdAt,
  isMine: comment.userId === actor.userId,
});

/** Comentario cuya tarea es visible para el actor (otra empresa o proyecto ajeno → 404). */
async function findVisibleComment(companyId, id, actor, transaction) {
  const comment = await findInCompany(TaskComment, companyId, id, { transaction, lock: transaction?.LOCK.UPDATE, notFoundMessage: NOT_FOUND });
  try {
    await findVisibleTask(companyId, comment.taskId, actor, { transaction });
  } catch (error) {
    if (error.statusCode === 404) throw AppError.notFound(NOT_FOUND);
    throw error;
  }
  return comment;
}

/** Comentarios de una tarea, del más antiguo al más reciente. */
async function list(companyId, taskId, actor) {
  const task = await findVisibleTask(companyId, taskId, actor);
  const rows = await TaskComment.findAll({ where: { companyId, taskId: task.id }, include, order: [['createdAt', 'ASC'], ['id', 'ASC']] });
  return rows.map((c) => serialize(c, actor));
}

async function create(companyId, taskId, { body }, actor) {
  return sequelize.transaction(async (transaction) => {
    const task = await findVisibleTask(companyId, taskId, actor, { transaction });
    const comment = await TaskComment.create({ companyId, taskId: task.id, userId: actor.userId, body }, { transaction });
    await audit.record(
      { ...actor, action: 'task.commented', entityType: 'task', entityId: task.id, newValues: { commentId: comment.id, body } },
      transaction
    );
    // Aviso al responsable y a quien creó la tarea (nunca a quien comenta).
    const assignee = await notifications.userOfEmployee(companyId, task.assigneeEmployeeId, { transaction });
    await notifications.notify(
      companyId,
      [assignee, task.createdByUserId],
      { type: 'task.commented', title: `Nuevo comentario en: ${task.title}`, body: body.length > 160 ? `${body.slice(0, 157)}…` : body, linkType: 'task', linkId: task.id, actorUserId: actor.userId },
      { transaction }
    );
    await comment.reload({ include, transaction });
    return serialize(comment, actor);
  });
}

async function update(companyId, id, { body }, actor) {
  return sequelize.transaction(async (transaction) => {
    const comment = await findVisibleComment(companyId, id, actor, transaction);
    if (comment.userId !== actor.userId) throw AppError.forbidden('Solo el autor puede editar su comentario');
    if (comment.body !== body) {
      const before = comment.body;
      await comment.update({ body, editedAt: new Date() }, { transaction });
      await audit.record(
        { ...actor, action: 'task.comment_edited', entityType: 'task', entityId: comment.taskId, oldValues: { commentId: comment.id, body: before }, newValues: { commentId: comment.id, body } },
        transaction
      );
    }
    await comment.reload({ include, transaction });
    return serialize(comment, actor);
  });
}

/** Elimina: el autor, o quien tiene tasks.delete (`actor.canModerate`). */
async function remove(companyId, id, actor) {
  return sequelize.transaction(async (transaction) => {
    const comment = await findVisibleComment(companyId, id, actor, transaction);
    if (comment.userId !== actor.userId && !actor.canModerate) {
      throw AppError.forbidden('Solo el autor, o quien puede eliminar tareas, elimina un comentario');
    }
    await comment.destroy({ transaction });
    await audit.record(
      { ...actor, action: 'task.comment_deleted', entityType: 'task', entityId: comment.taskId, oldValues: { commentId: comment.id, body: comment.body, authorId: comment.userId } },
      transaction
    );
  });
}

module.exports = { list, create, update, remove };
