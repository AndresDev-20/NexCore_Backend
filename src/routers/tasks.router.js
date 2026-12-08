'use strict';

const { Router } = require('express');
const controller = require('../controllers/tasks.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/task.validator');

/**
 * /tasks — tareas de los proyectos que el usuario puede ver.
 * Leer: tasks.read · Crear: tasks.create · Editar y mover: tasks.update ·
 * Eliminar: tasks.delete. Comentarios (19.2): GET/POST /:id/comments.
 */
const router = Router();
router.use(authenticate());
router.get('/', authorize('tasks.read'), validate(rules.listTasksRules), controller.list);
router.get('/:id', authorize('tasks.read'), validate(rules.idRules), controller.show);
router.post('/', authorize('tasks.create'), validate(rules.createTaskRules), controller.create);
router.patch('/:id', authorize('tasks.update'), validate(rules.updateTaskRules), controller.update);
router.post('/:id/move', authorize('tasks.update'), validate(rules.moveTaskRules), controller.move);
router.delete('/:id', authorize('tasks.delete'), validate(rules.idRules), controller.remove);
// Comentarios: los ve y escribe quien ve la tarea.
router.get('/:id/comments', authorize('tasks.read'), validate(rules.idRules), controller.listComments);
router.post('/:id/comments', authorize('tasks.read'), validate(rules.commentRules), controller.addComment);

/** /task-comments/:id — editar (solo el autor) y eliminar (el autor o tasks.delete). */
const commentsRouter = Router();
commentsRouter.use(authenticate());
commentsRouter.patch('/:id', authorize('tasks.read'), validate(rules.commentRules), controller.editComment);
commentsRouter.delete('/:id', authorize('tasks.read'), validate(rules.idRules), controller.removeComment);

module.exports = router;
module.exports.commentsRouter = commentsRouter;
