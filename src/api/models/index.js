'use strict';

/**
 * Punto único de acceso a la base de datos.
 *
 * - Crea la instancia de Sequelize con la configuración del entorno actual.
 * - Carga cada archivo *.model.js de esta carpeta.
 * - Ejecuta `associate(db)` de cada modelo para declarar sus relaciones.
 *
 * Uso: const { sequelize, User } = require('../api/models');
 *
 * La estructura de las tablas la crean SOLO las migraciones.
 * Aquí nunca se llama a sequelize.sync().
 */
const fs = require('node:fs');
const path = require('node:path');
const { Sequelize, DataTypes } = require('sequelize');

const env = process.env.NODE_ENV || 'development';
const dbConfig = require('../config/config')[env];

if (!dbConfig || !dbConfig.database) {
  throw new Error(`Falta la configuración de base de datos para el entorno "${env}"`);
}

const sequelize = new Sequelize(dbConfig.database, dbConfig.username, dbConfig.password, dbConfig);

const db = {};

fs.readdirSync(__dirname)
  .filter((file) => file.endsWith('.model.js'))
  .forEach((file) => {
    const defineModel = require(path.join(__dirname, file));
    const model = defineModel(sequelize, DataTypes);
    db[model.name] = model;
  });

Object.values(db).forEach((model) => {
  if (typeof model.associate === 'function') model.associate(db);
});

db.sequelize = sequelize;
db.Sequelize = Sequelize;

module.exports = db;
