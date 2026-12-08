'use strict';

const { Router } = require('express');
const controller = require('../controllers/infrastructure.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/domain.validator');
const { periodRules } = require('../validators/account-transfer.validator');

/**
 * /domains, /infrastructure-services, /infrastructure/renewals y /infrastructure/costs
 * (costos: infrastructure.read + infrastructure.financial).
 * Leer: infrastructure.read (los precios solo con infrastructure.financial) ·
 * Crear y editar (incluye cancelar o transferir): infrastructure.manage. No se borran.
 */
function crudRouter(handlers, { list, create, update }) {
  const router = Router();
  router.use(authenticate());
  router.get('/', authorize('infrastructure.read'), validate(list), handlers.list);
  router.get('/:id', authorize('infrastructure.read'), validate(rules.idRules), handlers.show);
  router.post('/', authorize('infrastructure.manage'), validate(create), handlers.create);
  router.patch('/:id', authorize('infrastructure.manage'), validate(update), handlers.update);
  return router;
}

const domainsRouter = crudRouter(controller.domains, {
  list: rules.listDomainsRules,
  create: rules.createDomainRules,
  update: rules.updateDomainRules,
});

const servicesRouter = crudRouter(controller.services, {
  list: rules.listServicesRules,
  create: rules.createServiceRules,
  update: rules.updateServiceRules,
});

const infrastructureRouter = Router();
infrastructureRouter.use(authenticate());
infrastructureRouter.get('/renewals', authorize('infrastructure.read'), validate(rules.renewalsRules), controller.renewals);
infrastructureRouter.get('/costs', authorize('infrastructure.read', 'infrastructure.financial'), validate(periodRules), controller.costs);

module.exports = { domainsRouter, servicesRouter, infrastructureRouter };
