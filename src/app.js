'use strict';

/**
 * Construye la aplicación Express sin abrir el puerto.
 * Separarla de server.js permite probarla con supertest.
 */
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');
const cookieParser = require('cookie-parser');

const config = require('./config/env');
const apiRouter = require('./routers');
const notFound = require('./middlewares/notFound');
const errorHandler = require('./middlewares/errorHandler');
const requestContext = require('./middlewares/request-context');

const app = express();

if (config.app.trustProxy > 0) {
  app.set('trust proxy', config.app.trustProxy);
}

// Identificador por petición y registro HTTP en JSON en producción (Fase 30).
app.use(requestContext);

// Seguridad: cabeceras HTTP seguras.
app.use(helmet());

// CORS: solo los orígenes de la lista. credentials=true para la cookie del refresh token (Fase 2).
app.use(
  cors({
    origin(origin, callback) {
      // Peticiones sin Origin (curl, Postman, servidor a servidor) no están sujetas a CORS.
      if (!origin || config.cors.origins.includes(origin)) return callback(null, true);
      return callback(null, false);
    },
    credentials: true,
    // El navegador solo deja leer el nombre del archivo descargado si se expone (reportes, Fase 27).
    exposedHeaders: ['Content-Disposition', 'X-Request-Id'],
  })
);

// Logs HTTP legibles en desarrollo (en producción los escribe requestContext en JSON; en pruebas, nada).
if (!config.isTest && !config.isProduction && process.env.LOG_FORMAT !== 'json') {
  app.use(morgan('dev'));
}

app.use(express.json({ limit: config.app.bodyLimit }));
app.use(express.urlencoded({ extended: false, limit: config.app.bodyLimit }));
app.use(cookieParser());

// Las respuestas de la API llevan datos privados: que ni el navegador (ni su
// caché de «atrás») ni un proxy las guarden (Fase 30). Una ruta puede cambiarlo.
app.use(config.app.apiPrefix, (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

app.use(config.app.apiPrefix, apiRouter);

app.use(notFound);
app.use(errorHandler);

module.exports = app;
