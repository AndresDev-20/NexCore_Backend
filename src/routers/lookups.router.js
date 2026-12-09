'use strict';

const { Router } = require('express');
const authenticate = require('../middlewares/authenticate');
const { authorize, authorizeAny, hasPermission } = require('../middlewares/authorize');
const { accessFromRequest } = require('../services/project-access.service');
const lookupService = require('../services/lookup.service');
const { sendSuccess } = require('../utils/response');

/**
 * /lookups — listas mínimas para formularios, según el permiso del módulo.
 *   GET /lookups/crm      (clients.read): monedas activas y usuarios activos (id y nombre).
 *   GET /lookups/projects (projects.create o projects.update): colaboradores,
 *       clientes, oportunidades ganadas y monedas activas (id y nombre).
 *   GET /lookups/finance  (finance.read): clientes, proveedores, proyectos,
 *       categorías, métodos de pago, cuentas, servidores y monedas activas, plazo de pago.
 *   GET /lookups/infrastructure (infrastructure.read): proveedores, clientes,
 *       proyectos, servidores, dominios y monedas activas.
 *   GET /lookups/contracts (contracts.read): clientes, proyectos, usuarios
 *       activos, categorías de ingreso y monedas activas.
 *   GET /lookups/tasks (tasks.read): proyectos visibles no archivados con su
 *       equipo, si el usuario registra horas de otros, y su colaborador.
 *   GET /lookups/reports (reports.read o reports.financial): proyectos visibles;
 *       con reports.financial, clientes, proveedores y categorías; con
 *       team.read, colaboradores (filtros de los reportes, Fase 28).
 */
const router = Router();
router.use(authenticate());

router.get('/crm', authorize('clients.read'), async (req, res) => {
  return sendSuccess(res, await lookupService.crmLookups(req.auth.companyId));
});

router.get('/projects', authorizeAny('projects.create', 'projects.update'), async (req, res) => {
  return sendSuccess(res, await lookupService.projectLookups(req.auth.companyId));
});

router.get('/finance', authorize('finance.read'), async (req, res) => {
  // Las categorías de gastos personales solo con finance.personal (Fase 31).
  return sendSuccess(res, await lookupService.financeLookups(req.auth.companyId, { canSeePersonal: await hasPermission(req, 'finance.personal') }));
});

router.get('/infrastructure', authorize('infrastructure.read'), async (req, res) => {
  return sendSuccess(res, await lookupService.infrastructureLookups(req.auth.companyId));
});

router.get('/contracts', authorize('contracts.read'), async (req, res) => {
  return sendSuccess(res, await lookupService.contractLookups(req.auth.companyId));
});

router.get('/tasks', authorize('tasks.read'), async (req, res) => {
  const actor = { ...accessFromRequest(req), canManageProjects: await hasPermission(req, 'projects.update') };
  return sendSuccess(res, await lookupService.taskLookups(req.auth.companyId, actor));
});

/** Documentos (21.5): categorías, tipos permitidos y a qué se puede vincular. */
router.get('/documents', authorize('documents.read'), async (req, res) => {
  const { documentActor } = require('../services/document-access.service');
  return sendSuccess(res, await lookupService.documentLookups(req.auth.companyId, await documentActor(req)));
});

/** Calendario (21.3): usuarios activos para invitar a un evento (id y nombre). */
router.get('/calendar', authorize('calendar.read'), async (req, res) => {
  const { users } = await lookupService.crmLookups(req.auth.companyId);
  return sendSuccess(res, { users });
});

/** Licencias (23.5): productos con planes y precios, instalaciones con tenants, clientes y contratos abiertos. */
router.get('/licenses', authorize('licenses.manage'), async (req, res) => {
  return sendSuccess(res, await lookupService.licenseLookups(req.auth.companyId));
});

/** Reportes (28.1): las listas de sus filtros, según lo que el usuario puede ver. */
router.get('/reports', authorizeAny('reports.read', 'reports.financial'), async (req, res) => {
  const access = req.auth.access;
  const actor = { ...accessFromRequest(req), can: (key) => Boolean(access.isSuperadmin || access.permissionSet.has(key)) };
  return sendSuccess(res, await lookupService.reportLookups(req.auth.companyId, actor));
});

module.exports = router;
