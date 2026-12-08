'use strict';

/**
 * Monitoreo real (Fase 29, tarea 29.5). Nada simulado: sin chequeo o sin
 * agente no hay datos.
 *
 * - `monitored_sites`: URL que NexCore revisa por HTTP (disponibilidad y tiempo
 *   de respuesta), con su estado actual (`unknown` → `up` / `down`).
 * - `site_checks`: cada revisión (14 días) y `site_check_hourly`: resumen por
 *   hora (13 meses).
 * - `server_monitors`: el agente de un servidor: su credencial (hash SHA-256,
 *   nunca el secreto), umbrales de alerta y estado (`waiting` sin reportes aún,
 *   `reporting`, `silent` sin reportar hace más de 15 minutos).
 * - `server_metrics`: cada reporte del agente (14 días) y
 *   `server_metrics_hourly`: resumen por hora (13 meses).
 * - `domains.ssl_*`: el último chequeo del certificado del dominio.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const ts = {
      created_at: { type: Sequelize.DATE(3), allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP(3)') },
      updated_at: { type: Sequelize.DATE(3), allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP(3)') },
    };
    const company = { type: Sequelize.UUID, allowNull: false, references: { model: 'companies', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'RESTRICT' };
    const pct = { type: Sequelize.DECIMAL(5, 2), allowNull: true };

    await queryInterface.createTable('monitored_sites', {
      id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
      company_id: company,
      name: { type: Sequelize.STRING(120), allowNull: false },
      url: { type: Sequelize.STRING(500), allowNull: false },
      project_id: { type: Sequelize.UUID, allowNull: true, references: { model: 'projects', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'SET NULL' },
      server_id: { type: Sequelize.UUID, allowNull: true, references: { model: 'servers', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'SET NULL' },
      is_active: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
      check_interval_minutes: { type: Sequelize.SMALLINT.UNSIGNED, allowNull: false, defaultValue: 5 },
      expected_status: { type: Sequelize.SMALLINT.UNSIGNED, allowNull: true },
      status: { type: Sequelize.ENUM('unknown', 'up', 'down'), allowNull: false, defaultValue: 'unknown' },
      consecutive_failures: { type: Sequelize.TINYINT.UNSIGNED, allowNull: false, defaultValue: 0 },
      last_checked_at: { type: Sequelize.DATE(3), allowNull: true },
      last_status_code: { type: Sequelize.SMALLINT.UNSIGNED, allowNull: true },
      last_response_ms: { type: Sequelize.INTEGER.UNSIGNED, allowNull: true },
      last_error: { type: Sequelize.STRING(300), allowNull: true },
      status_changed_at: { type: Sequelize.DATE(3), allowNull: true },
      next_check_at: { type: Sequelize.DATE(3), allowNull: true },
      ...ts,
    });
    try {
      await queryInterface.addIndex('monitored_sites', ['company_id', 'url'], { name: 'monitored_sites_company_url_uq', unique: true });
      await queryInterface.addIndex('monitored_sites', ['is_active', 'next_check_at'], { name: 'monitored_sites_due_idx' });

      await queryInterface.createTable('site_checks', {
        id: { type: Sequelize.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
        company_id: company,
        site_id: { type: Sequelize.UUID, allowNull: false, references: { model: 'monitored_sites', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'CASCADE' },
        checked_at: { type: Sequelize.DATE(3), allowNull: false },
        ok: { type: Sequelize.BOOLEAN, allowNull: false },
        status_code: { type: Sequelize.SMALLINT.UNSIGNED, allowNull: true },
        response_ms: { type: Sequelize.INTEGER.UNSIGNED, allowNull: true },
        error: { type: Sequelize.STRING(300), allowNull: true },
      });
      await queryInterface.addIndex('site_checks', ['site_id', 'checked_at'], { name: 'site_checks_site_time_idx' });
      await queryInterface.addIndex('site_checks', ['checked_at'], { name: 'site_checks_time_idx' });

      await queryInterface.createTable('site_check_hourly', {
        site_id: { type: Sequelize.UUID, primaryKey: true, allowNull: false, references: { model: 'monitored_sites', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'CASCADE' },
        hour: { type: Sequelize.DATE, primaryKey: true, allowNull: false },
        company_id: company,
        checks: { type: Sequelize.SMALLINT.UNSIGNED, allowNull: false },
        failures: { type: Sequelize.SMALLINT.UNSIGNED, allowNull: false },
        avg_ms: { type: Sequelize.INTEGER.UNSIGNED, allowNull: true },
        max_ms: { type: Sequelize.INTEGER.UNSIGNED, allowNull: true },
      });
      await queryInterface.addIndex('site_check_hourly', ['hour'], { name: 'site_check_hourly_hour_idx' });

      await queryInterface.createTable('server_monitors', {
        id: { type: Sequelize.UUID, primaryKey: true, allowNull: false },
        company_id: company,
        server_id: { type: Sequelize.UUID, allowNull: false, references: { model: 'servers', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'CASCADE' },
        is_enabled: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
        secret_hash: { type: Sequelize.CHAR(64), allowNull: false },
        secret_hint: { type: Sequelize.CHAR(4), allowNull: false },
        secret_rotated_at: { type: Sequelize.DATE(3), allowNull: false },
        cpu_alert_pct: { type: Sequelize.TINYINT.UNSIGNED, allowNull: false, defaultValue: 90 },
        memory_alert_pct: { type: Sequelize.TINYINT.UNSIGNED, allowNull: false, defaultValue: 90 },
        disk_alert_pct: { type: Sequelize.TINYINT.UNSIGNED, allowNull: false, defaultValue: 85 },
        status: { type: Sequelize.ENUM('waiting', 'reporting', 'silent'), allowNull: false, defaultValue: 'waiting' },
        status_changed_at: { type: Sequelize.DATE(3), allowNull: true },
        last_report_at: { type: Sequelize.DATE(3), allowNull: true },
        last_report_ip: { type: Sequelize.STRING(45), allowNull: true },
        agent_version: { type: Sequelize.STRING(20), allowNull: true },
        reported_hostname: { type: Sequelize.STRING(253), allowNull: true },
        alert_state: { type: Sequelize.JSON, allowNull: true },
        ...ts,
      });
      await queryInterface.addIndex('server_monitors', ['server_id'], { name: 'server_monitors_server_uq', unique: true });
      await queryInterface.addIndex('server_monitors', ['status', 'last_report_at'], { name: 'server_monitors_status_idx' });

      await queryInterface.createTable('server_metrics', {
        id: { type: Sequelize.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
        company_id: company,
        server_id: { type: Sequelize.UUID, allowNull: false, references: { model: 'servers', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'CASCADE' },
        recorded_at: { type: Sequelize.DATE(3), allowNull: false },
        cpu_pct: pct,
        memory_pct: pct,
        memory_total_mb: { type: Sequelize.INTEGER.UNSIGNED, allowNull: true },
        disk_pct: pct,
        disk_total_gb: { type: Sequelize.DECIMAL(10, 2), allowNull: true },
        load_1: { type: Sequelize.DECIMAL(7, 2), allowNull: true },
        load_5: { type: Sequelize.DECIMAL(7, 2), allowNull: true },
        load_15: { type: Sequelize.DECIMAL(7, 2), allowNull: true },
        uptime_seconds: { type: Sequelize.INTEGER.UNSIGNED, allowNull: true },
      });
      await queryInterface.addIndex('server_metrics', ['server_id', 'recorded_at'], { name: 'server_metrics_server_time_idx' });
      await queryInterface.addIndex('server_metrics', ['recorded_at'], { name: 'server_metrics_time_idx' });

      await queryInterface.createTable('server_metrics_hourly', {
        server_id: { type: Sequelize.UUID, primaryKey: true, allowNull: false, references: { model: 'servers', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'CASCADE' },
        hour: { type: Sequelize.DATE, primaryKey: true, allowNull: false },
        company_id: company,
        samples: { type: Sequelize.SMALLINT.UNSIGNED, allowNull: false },
        cpu_avg: pct,
        cpu_max: pct,
        memory_avg: pct,
        memory_max: pct,
        disk_max: pct,
        load_avg: { type: Sequelize.DECIMAL(7, 2), allowNull: true },
      });
      await queryInterface.addIndex('server_metrics_hourly', ['hour'], { name: 'server_metrics_hourly_hour_idx' });

      await queryInterface.addColumn('domains', 'ssl_checked_at', { type: Sequelize.DATE(3), allowNull: true });
      await queryInterface.addColumn('domains', 'ssl_valid_to', { type: Sequelize.DATE(3), allowNull: true });
      await queryInterface.addColumn('domains', 'ssl_issuer', { type: Sequelize.STRING(200), allowNull: true });
      await queryInterface.addColumn('domains', 'ssl_trusted', { type: Sequelize.BOOLEAN, allowNull: true });
      await queryInterface.addColumn('domains', 'ssl_error', { type: Sequelize.STRING(300), allowNull: true });
    } catch (error) {
      await module.exports.down(queryInterface);
      throw error;
    }
  },

  async down(queryInterface) {
    const [cols] = await queryInterface.sequelize.query("SHOW COLUMNS FROM domains LIKE 'ssl_%'");
    for (const col of cols) await queryInterface.removeColumn('domains', col.Field);
    for (const table of ['server_metrics_hourly', 'server_metrics', 'server_monitors', 'site_check_hourly', 'site_checks', 'monitored_sites']) {
      await queryInterface.sequelize.query(`DROP TABLE IF EXISTS ${table}`);
    }
  },
};
