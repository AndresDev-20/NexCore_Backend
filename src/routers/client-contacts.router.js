'use strict';

const { Router } = require('express');
const controller = require('../controllers/client-contacts.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/client-contact.validator');

/**
 * /contacts/:id — editar o eliminar un contacto de cliente.
 * (Listar y crear van anidados en /clients/:clientId/contacts.)
 * Eliminar un contacto es editar los datos del cliente: exige clients.update.
 */
const router = Router();
router.use(authenticate());

router.patch('/:id', authorize('clients.update'), validate(rules.updateContactRules), controller.update);
router.delete('/:id', authorize('clients.update'), validate(rules.contactIdRules), controller.remove);

module.exports = router;
