'use strict';

/**
 * Router principal de la API v1.
 * Cada recurso registra aquí su router: router.use('/clients', clientsRouter), etc.
 */
const { Router } = require('express');
const { apiLimiter } = require('../middlewares/rateLimit');
const authRouter = require('./auth.router');
const healthRouter = require('./health.router');
const { rolesRouter, permissionsRouter } = require('./roles.router');
const { companyRouter, auditRouter } = require('./company.router');
const { currenciesRouter, exchangeRatesRouter } = require('./currencies.router');
const { categoriesRouter, paymentMethodsRouter } = require('./catalogs.router');
const usersRouter = require('./users.router');
const employeesRouter = require('./employees.router');
const clientsRouter = require('./clients.router');
const clientContactsRouter = require('./client-contacts.router');
const opportunitiesRouter = require('./opportunities.router');
const clientActivitiesRouter = require('./client-activities.router');
const lookupsRouter = require('./lookups.router');
const projectsRouter = require('./projects.router');
const projectMembersRouter = require('./project-members.router');
const { milestonesRouter, versionsRouter } = require('./project-deliveries.router');
const { vendorsRouter, accountsRouter } = require('./finance-catalogs.router');
const { receivablesRouter, payablesRouter } = require('./finance-documents.router');
const { paymentsRouter, paidExpenseRouter } = require('./payments.router');
const { transfersRouter, financeRouter } = require('./finance-operations.router');
const serversRouter = require('./servers.router');
const contractsRouter = require('./contracts.router');
const recurringServicesRouter = require('./recurring-services.router');
const recurringChargesRouter = require('./recurring-charges.router');
const tasksRouter = require('./tasks.router');
const timeEntriesRouter = require('./time-entries.router');
const documentsRouter = require('./documents.router');
const calendarRouter = require('./calendar.router');
const notificationsRouter = require('./notifications.router');
const productsRouter = require('./products.router');
const installationsRouter = require('./installations.router');
const integrationsRouter = require('./integrations.router');
const monitoringRouter = require('./monitoring.router');
const ownerWithdrawalsRouter = require('./owner-withdrawals.router');
const projectSalesRouter = require('./project-sales.router');
const coffeeRouter = require('./coffee.router');
const licensesRouter = require('./licenses.router');
const dashboardRouter = require('./dashboard.router');
const reportsRouter = require('./reports.router');
const { domainsRouter, servicesRouter, infrastructureRouter } = require('./infrastructure.router');

const router = Router();

router.use(apiLimiter);

router.use('/health', healthRouter);
router.use('/auth', authRouter);
router.use('/roles', rolesRouter);
router.use('/permissions', permissionsRouter);
router.use('/company', companyRouter);
router.use('/audit-logs', auditRouter);
router.use('/currencies', currenciesRouter);
router.use('/exchange-rates', exchangeRatesRouter);
router.use('/categories', categoriesRouter);
router.use('/payment-methods', paymentMethodsRouter);
router.use('/users', usersRouter);
router.use('/employees', employeesRouter);
router.use('/clients', clientsRouter);
router.use('/contacts', clientContactsRouter);
router.use('/opportunities', opportunitiesRouter);
router.use('/activities', clientActivitiesRouter);
router.use('/lookups', lookupsRouter);
router.use('/projects', projectsRouter);
router.use('/project-members', projectMembersRouter);
router.use('/project-milestones', milestonesRouter);
router.use('/project-versions', versionsRouter);
router.use('/vendors', vendorsRouter);
router.use('/financial-accounts', accountsRouter);
router.use('/receivables', receivablesRouter);
router.use('/payables/paid', paidExpenseRouter);
router.use('/payables', payablesRouter);
router.use('/payments', paymentsRouter);
router.use('/account-transfers', transfersRouter);
// Gastos personales: retiros del dueño (Fase 31).
router.use('/owner-withdrawals', ownerWithdrawalsRouter);
// Fase 32: ventas de proyectos a varios clientes.
router.use('/project-sales', projectSalesRouter);
// Fase 34: NexCoffe, el cultivo de café del dueño.
router.use('/coffee', coffeeRouter);
router.use('/finance', financeRouter);
router.use('/servers', serversRouter);
router.use('/contracts', contractsRouter);
router.use('/recurring-services', recurringServicesRouter);
router.use('/recurring-charges', recurringChargesRouter);
router.use('/tasks', tasksRouter);
router.use('/task-comments', tasksRouter.commentsRouter);
router.use('/time-entries', timeEntriesRouter);
router.use('/documents', documentsRouter);
router.use('/calendar', calendarRouter);
router.use('/notifications', notificationsRouter);
router.use('/products', productsRouter);
router.use('/installations', installationsRouter);
router.use('/licenses', licensesRouter);
router.use('/dashboard', dashboardRouter);
router.use('/reports', reportsRouter);
// API para los productos (autenticada con la instalación, no con usuarios).
router.use('/integrations', integrationsRouter);
router.use('/domains', domainsRouter);
router.use('/infrastructure-services', servicesRouter);
router.use('/infrastructure', infrastructureRouter);
// Monitoreo (Fase 29): el agente de los servidores se autentica con su credencial, no con usuarios.
router.use('/monitoring', monitoringRouter);

module.exports = router;
