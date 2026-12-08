'use strict';

/**
 * Deja la base de pruebas limpia antes de cada `npm test`:
 * 1. Elimina TODAS las tablas de la base de test.
 * 2. Ejecuta las migraciones.
 * 3. Ejecuta los seeders.
 *
 * Protección: solo actúa si el nombre de la base termina en "_test".
 */
process.env.NODE_ENV = 'test';

const { execSync } = require('node:child_process');
const path = require('node:path');
const mysql = require('mysql2/promise');
const { test: config } = require('../../src/api/config/config');

async function dropAllTables() {
  if (!config.database || !config.database.endsWith('_test')) {
    throw new Error(`Base de pruebas inválida: "${config.database}". Debe terminar en _test.`);
  }

  const connection = await mysql.createConnection({
    host: config.host,
    port: config.port,
    user: config.username,
    password: config.password ?? undefined,
    database: config.database,
  });

  try {
    const [tables] = await connection.query(
      'SELECT table_name AS name FROM information_schema.tables WHERE table_schema = ?',
      [config.database]
    );
    await connection.query('SET FOREIGN_KEY_CHECKS = 0');
    for (const { name } of tables) {
      await connection.query(`DROP TABLE IF EXISTS \`${name}\``);
    }
    await connection.query('SET FOREIGN_KEY_CHECKS = 1');
  } finally {
    await connection.end();
  }
}

function runCli(command) {
  execSync(`npx sequelize-cli ${command} --env test`, {
    cwd: path.resolve(__dirname, '../..'),
    stdio: 'pipe',
    env: { ...process.env, NODE_ENV: 'test' },
  });
}

(async () => {
  try {
    await dropAllTables();
    runCli('db:migrate');
    runCli('db:seed:all');
    console.log(`Base de pruebas "${config.database}" lista (migraciones + seeders).`);
  } catch (error) {
    console.error('No se pudo preparar la base de pruebas:', error.stderr?.toString() || error.message);
    process.exit(1);
  }
})();
