'use strict';

const { Router } = require('express');
const controller = require('../controllers/employees.controller');
const authenticate = require('../middlewares/authenticate');
const { authorize } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const rules = require('../validators/employee.validator');

/**
 * /employees — equipo. Leer: team.read. Crear/editar: team.manage.
 * El costo por hora además exige team.costs (lo controla el servicio).
 */
const router = Router();
router.use(authenticate());

router.get('/', authorize('team.read'), validate(rules.listEmployeesRules), controller.list);
router.get('/:id', authorize('team.read'), validate(rules.employeeIdRules), controller.show);
router.post('/', authorize('team.manage'), validate(rules.createEmployeeRules), controller.create);
router.patch('/:id', authorize('team.manage'), validate(rules.updateEmployeeRules), controller.update);

module.exports = router;
