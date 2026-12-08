'use strict';

const { Router } = require('express');
const controller = require('../controllers/projects.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/project.validator');
const membersController = require('../controllers/project-members.controller');
const memberRules = require('../validators/project-member.validator');
const deliveriesController = require('../controllers/project-deliveries.controller');
const deliveryRules = require('../validators/project-delivery.validator');

/**
 * /projects — proyectos y productos.
 * Leer: projects.read · Crear: projects.create · Editar y cambiar estado:
 * projects.update · Archivar: projects.delete. El precio además exige
 * projects.financial (lo controla el servicio).
 */
const router = Router();
router.use(authenticate());

router.get('/', authorize('projects.read'), validate(rules.listProjectsRules), controller.list);
router.get('/summary', authorize('projects.read'), controller.summary);
router.get('/:id', authorize('projects.read'), validate(rules.projectIdRules), controller.show);
router.get('/:id/status-history', authorize('projects.read'), validate(rules.projectIdRules), controller.statusHistory);
router.post('/', authorize('projects.create'), validate(rules.createProjectRules), controller.create);
router.patch('/:id', authorize('projects.update'), validate(rules.updateProjectRules), controller.update);
router.post('/:id/status', authorize('projects.update'), validate(rules.changeStatusRules), controller.changeStatus);
router.post('/:id/archive', authorize('projects.delete'), validate(rules.projectIdRules), controller.archive);
router.post('/:id/unarchive', authorize('projects.delete'), validate(rules.projectIdRules), controller.unarchive);

// Equipo del proyecto
router.get('/:id/members', authorize('projects.read'), validate(memberRules.listMembersRules), membersController.list);
router.post('/:id/members', authorize('projects.update'), validate(memberRules.addMemberRules), membersController.add);

// Entregas (hitos) y versiones
router.get('/:id/milestones', authorize('projects.read'), validate(deliveryRules.projectIdRules), deliveriesController.listMilestones);
router.post('/:id/milestones', authorize('projects.update'), validate(deliveryRules.createMilestoneRules), deliveriesController.createMilestone);
router.get('/:id/versions', authorize('projects.read'), validate(deliveryRules.projectIdRules), deliveriesController.listVersions);
router.post('/:id/versions', authorize('projects.update'), validate(deliveryRules.createVersionRules), deliveriesController.createVersion);

module.exports = router;
