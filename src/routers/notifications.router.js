'use strict';

const { Router } = require('express');
const { body, query } = require('express-validator');
const authenticate = require('../middlewares/authenticate');
const { withAccess } = require('../middlewares/authorize');
const validate = require('../middlewares/validate');
const { paginationRules, uuidParam } = require('../validators/common.validator');
const service = require('../services/notification.service');
const preferences = require('../services/notification-preference.service');
const email = require('../services/email.service');
const AppError = require('../utils/AppError');
const { User, EmailDelivery } = require('../api/models');
const { Op } = require('sequelize');
const { sendSuccess, sendPaginated } = require('../utils/response');

/**
 * /notifications — la bandeja del usuario autenticado. No exige otro permiso:
 * cada uno ve y marca solo sus avisos (los ajenos responden 404).
 */
const router = Router();
router.use(authenticate());

router.get('/', validate([...paginationRules, query('unread').optional().isBoolean().withMessage('unread debe ser true o false').toBoolean()]), async (req, res) => {
  const { rows, meta } = await service.list(req.auth.companyId, req.auth.userId, req.validated);
  return sendPaginated(res, rows, meta);
});

/* ------------------- preferencias (Fase 29, tarea 29.3) ------------------- */

const preferenceRules = [
  body('preferences').isArray({ min: 1, max: 50 }).withMessage('preferences debe ser una lista de 1 a 50 tipos'),
  body('preferences.*.type').isString().withMessage('type es obligatorio').bail().trim().isLength({ min: 1, max: 40 }).withMessage('type no es válido'),
  body('preferences.*.inApp').isBoolean({ strict: true }).withMessage('inApp debe ser true o false'),
  body('preferences.*.email').isBoolean({ strict: true }).withMessage('email debe ser true o false'),
];

router.get('/preferences', withAccess, async (req, res) => sendSuccess(res, await preferences.listFor(req.auth.companyId, req.auth.userId, req.auth.access)));

router.put('/preferences', withAccess, validate(preferenceRules), async (req, res) =>
  sendSuccess(res, await preferences.update(req.auth.companyId, req.auth.userId, req.auth.access, req.validated.preferences))
);

/** Pausa entre correos de prueba de un mismo usuario. */
const TEST_EMAIL_COOLDOWN_MS = 60 * 1000;

/**
 * Correo de prueba a la propia dirección (comprueba el SMTP). 409 si el correo
 * está apagado, el usuario no tiene dirección o pidió otro hace menos de un minuto.
 */
router.post('/preferences/test-email', async (req, res) => {
  const { companyId, userId } = req.auth;
  if (!email.isEnabled()) throw AppError.conflict('El correo no está configurado en el servidor (SMTP_HOST en el .env)');
  const user = await User.findOne({ where: { id: userId, companyId }, attributes: ['id', 'email', 'fullName'] });
  if (!user?.email) throw AppError.conflict('Tu usuario no tiene correo electrónico registrado');
  const recent = await EmailDelivery.count({
    where: { userId, notificationType: 'system.test', createdAt: { [Op.gt]: new Date(Date.now() - TEST_EMAIL_COOLDOWN_MS) } },
  });
  if (recent) throw AppError.conflict('Ya enviamos un correo de prueba hace menos de un minuto. Espera un momento.');
  return sendSuccess(res, { ...(await email.sendTest(companyId, user)), to: user.email });
});

router.get('/unread-count', async (req, res) => sendSuccess(res, await service.unreadCount(req.auth.companyId, req.auth.userId)));

router.post('/read-all', async (req, res) => sendSuccess(res, await service.markAllRead(req.auth.companyId, req.auth.userId)));

router.post('/:id/read', validate([uuidParam('id')]), async (req, res) => sendSuccess(res, await service.markRead(req.auth.companyId, req.auth.userId, req.validated.id)));

module.exports = router;
