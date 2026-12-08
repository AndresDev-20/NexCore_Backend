'use strict';

const { Router } = require('express');
const controller = require('../controllers/documents.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const { singleFile } = require('../middlewares/upload');
const rules = require('../validators/document.validator');

/**
 * /documents — documentos de la empresa en el almacenamiento privado.
 * Ver y descargar: documents.read · Subir, versiones y editar: documents.upload ·
 * Archivar, restaurar y eliminar (solo archivados): documents.delete.
 * La subida (multipart, campo "file") se procesa después de validar el permiso.
 */
const router = Router();
router.use(authenticate());
router.get('/', authorize('documents.read'), validate(rules.listRules), controller.list);
// Antes de /:id para que "counts" no se tome como identificador.
router.get('/counts', authorize('documents.read'), validate(rules.countsRules), controller.counts);
router.get('/:id', authorize('documents.read'), validate(rules.idRules), controller.show);
router.get('/:id/download', authorize('documents.read'), validate(rules.downloadRules), controller.download);
router.post('/', authorize('documents.upload'), singleFile(), validate(rules.createRules), controller.create);
router.post('/:id/versions', authorize('documents.upload'), singleFile(), validate(rules.versionRules), controller.addVersion);
router.patch('/:id', authorize('documents.upload'), validate(rules.updateRules), controller.update);
router.post('/:id/archive', authorize('documents.delete'), validate(rules.idRules), controller.archive);
router.post('/:id/restore', authorize('documents.delete'), validate(rules.idRules), controller.restore);
router.delete('/:id', authorize('documents.delete'), validate(rules.idRules), controller.remove);

module.exports = router;
