'use strict';

const { Router } = require('express');
const controller = require('../controllers/clients.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/client.validator');
const contactsController = require('../controllers/client-contacts.controller');
const contactRules = require('../validators/client-contact.validator');

/**
 * /clients — clientes y prospectos.
 * Leer: clients.read · Crear: clients.create · Editar: clients.update ·
 * Archivar/desarchivar: clients.delete (nunca se borran).
 */
const router = Router();
router.use(authenticate());

router.get('/', authorize('clients.read'), validate(rules.listClientsRules), controller.list);
router.get('/:id', authorize('clients.read'), validate(rules.clientIdRules), controller.show);
router.post('/', authorize('clients.create'), validate(rules.createClientRules), controller.create);
router.patch('/:id', authorize('clients.update'), validate(rules.updateClientRules), controller.update);
router.post('/:id/archive', authorize('clients.delete'), validate(rules.clientIdRules), controller.archive);
router.post('/:id/unarchive', authorize('clients.delete'), validate(rules.clientIdRules), controller.unarchive);

// Contactos del cliente
router.get('/:clientId/contacts', authorize('clients.read'), validate(contactRules.clientContactsRules), contactsController.listByClient);
router.post('/:clientId/contacts', authorize('clients.create'), validate(contactRules.createContactRules), contactsController.create);

module.exports = router;
