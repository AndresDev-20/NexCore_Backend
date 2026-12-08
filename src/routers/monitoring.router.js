'use strict';

/**
 * /monitoring (Fase 29, tarea 29.5).
 * - Agente (sin usuarios): GET /agent/nexcore-agent.sh (el script, público:
 *   no lleva secretos) y POST /agent/report (con la credencial del servidor).
 * - Usuarios: lectura con infrastructure.read; cambios, credenciales y
 *   «revisar ahora» con infrastructure.manage.
 */
const fs = require('node:fs');
const path = require('node:path');
const { Router } = require('express');
const authenticate = require('../middlewares/authenticate');
const authenticateAgent = require('../middlewares/authenticate-agent');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/monitoring.validator');
const controller = require('../controllers/monitoring.controller');

// El script se lee una vez y siempre con saltos de línea de Linux.
const AGENT_SCRIPT = fs.readFileSync(path.resolve(__dirname, '../../agent/nexcore-agent.sh'), 'utf8').replace(/\r\n/g, '\n');

const agentRouter = Router();
agentRouter.get('/nexcore-agent.sh', (req, res) => {
  res.set('Content-Type', 'text/x-shellscript; charset=utf-8');
  res.set('Content-Disposition', 'attachment; filename="nexcore-agent.sh"');
  res.send(AGENT_SCRIPT);
});
agentRouter.post('/report', authenticateAgent(), validate(rules.agentReportRules), controller.agentReport);

const router = Router();
router.use('/agent', agentRouter);
router.use(authenticate());

router.get('/overview', authorize('infrastructure.read'), controller.overview);
router.get('/sites', authorize('infrastructure.read'), validate(rules.listSitesRules), controller.listSites);
router.get('/sites/candidates', authorize('infrastructure.read'), controller.candidates);
router.get('/sites/:id', authorize('infrastructure.read'), validate(rules.siteDetailRules), controller.showSite);
router.post('/sites', authorize('infrastructure.manage'), validate(rules.createSiteRules), controller.createSite);
router.patch('/sites/:id', authorize('infrastructure.manage'), validate(rules.updateSiteRules), controller.updateSite);
router.post('/sites/:id/check', authorize('infrastructure.manage'), validate(rules.idRules), controller.checkSite);
router.get('/servers/:serverId', authorize('infrastructure.read'), validate(rules.serverRules), controller.showServer);
router.post('/servers/:serverId/credentials', authorize('infrastructure.manage'), validate(rules.serverIdRules), controller.issueCredentials);
router.patch('/servers/:serverId', authorize('infrastructure.manage'), validate(rules.serverSettingsRules), controller.updateServer);
router.post('/domains/:domainId/ssl-check', authorize('infrastructure.manage'), validate(rules.domainIdRules), controller.checkDomain);

module.exports = router;
