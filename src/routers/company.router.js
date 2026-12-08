'use strict';

const { Router } = require('express');
const companyController = require('../controllers/company.controller');
const auditController = require('../controllers/audit.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize, withAccess } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const {
  updateCompanyRules,
  updateSettingsRules,
  listAuditLogsRules,
  auditHistoryRules,
} = require('../validators/company.validator');

/** /company — datos y preferencias de la empresa del usuario. */
const companyRouter = Router();
companyRouter.use(authenticate());

companyRouter.get('/', authorize('company.read'), companyController.show);
companyRouter.patch(
  '/',
  authorize('company.update'),
  validate(updateCompanyRules),
  companyController.update
);
companyRouter.get('/settings', authorize('company.read'), companyController.showSettings);
companyRouter.patch(
  '/settings',
  authorize('company.update'),
  validate(updateSettingsRules),
  companyController.updateSettings
);

/** /audit-logs — consulta del registro de auditoría. */
const auditRouter = Router();
auditRouter.get(
  '/',
  authenticate(),
  authorize('audit.read'),
  validate(listAuditLogsRules),
  auditController.list
);
// Historial de un registro (29.1): audit.read o el permiso de lectura de su módulo (lo revisa el controlador).
auditRouter.get('/history/:entityType/:entityId', authenticate(), withAccess, validate(auditHistoryRules), auditController.history);

module.exports = { companyRouter, auditRouter };
