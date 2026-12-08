'use strict';

const { Router } = require('express');
const controller = require('../controllers/project-deliveries.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/project-delivery.validator');

/**
 * Edición de entregas y versiones por su propio id:
 *   /project-milestones/:id  y  /project-versions/:id   (projects.update)
 * (Listar y crear van anidados en /projects/:id/milestones y /versions.)
 */
const milestonesRouter = Router();
milestonesRouter.use(authenticate());
milestonesRouter.patch('/:id', authorize('projects.update'), validate(rules.updateMilestoneRules), controller.updateMilestone);
milestonesRouter.post('/:id/status', authorize('projects.update'), validate(rules.milestoneStatusRules), controller.changeMilestoneStatus);

const versionsRouter = Router();
versionsRouter.use(authenticate());
versionsRouter.patch('/:id', authorize('projects.update'), validate(rules.updateVersionRules), controller.updateVersion);

module.exports = { milestonesRouter, versionsRouter };
