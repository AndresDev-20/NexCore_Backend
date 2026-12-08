'use strict';

/**
 * Configuración de base de datos por entorno.
 *
 * La usan tanto Sequelize CLI (migraciones/seeders) como la aplicación
 * (src/api/models/index.js). Por eso carga el .env por su cuenta: el CLI
 * se ejecuta fuera de server.js.
 */
const path = require('node:path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../../../.env'), quiet: true });

const isTrue = (value) => String(value).toLowerCase() === 'true';

// Opciones comunes a todos los entornos.
const common = {
  dialect: 'mysql',
  // Las fechas se guardan en UTC. El frontend las muestra en America/Bogota.
  timezone: '+00:00',
  logging: isTrue(process.env.DB_LOGGING) ? console.log : false,
  define: {
    underscored: true, // columnas en snake_case: created_at, company_id
    timestamps: true,
    charset: 'utf8mb4',
    collate: 'utf8mb4_0900_ai_ci',
  },
  dialectOptions: {
    // DECIMAL se recibe como string para no perder precisión en importes.
    decimalNumbers: false,
    dateStrings: false,
  },
  pool: { max: 10, min: 0, acquire: 30000, idle: 10000 },
  migrationStorageTableName: 'sequelize_meta',
  seederStorage: 'sequelize',
  seederStorageTableName: 'sequelize_data',
};

function fromEnv(suffix) {
  return {
    ...common,
    host: process.env[`DB_HOST${suffix}`],
    port: Number.parseInt(process.env[`DB_PORT${suffix}`] || '3306', 10),
    username: process.env[`DB_USERNAME${suffix}`],
    password: process.env[`DB_PASSWORD${suffix}`] || null,
    database: process.env[`DB_NAME${suffix}`],
  };
}

const test = fromEnv('_TEST');

// Protección: las pruebas vacían la base de test. Nunca debe apuntar a otra.
if (test.database && !test.database.endsWith('_test')) {
  throw new Error(`DB_NAME_TEST debe terminar en "_test" (valor actual: "${test.database}")`);
}

const production = fromEnv('');
if (isTrue(process.env.DB_SSL)) {
  production.dialectOptions = {
    ...production.dialectOptions,
    ssl: { rejectUnauthorized: true },
  };
}

module.exports = {
  development: fromEnv('_DEV'),
  test,
  production,
};
