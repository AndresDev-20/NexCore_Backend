'use strict';

/**
 * Monitoreo (Fase 29, tarea 29.5). Valores fijos del diseño aprobado.
 */
module.exports = Object.freeze({
  /** Minutos entre revisiones de un sitio que se pueden elegir. */
  SITE_INTERVALS: Object.freeze([1, 5, 10, 15, 30, 60]),
  /** Tiempo máximo de una revisión HTTP o SSL. */
  CHECK_TIMEOUT_MS: 10_000,
  /** Fallos seguidos para dar un sitio por caído (evita alertas por un tropiezo). */
  SITE_DOWN_AFTER_FAILURES: 2,
  /** Revisiones de sitios en paralelo en cada vuelta. */
  SITE_CHECK_CONCURRENCY: 5,
  /** El agente reporta cada 5 minutos; sin reporte en este tiempo, el servidor está «sin reportar». */
  SERVER_SILENT_AFTER_MINUTES: 15,
  /** Un reporte por servidor cada este tiempo como máximo (el cron es de 5 minutos). */
  REPORT_MIN_INTERVAL_MS: 60_000,
  /** Reportes seguidos sobre el umbral para alertar (3 × 5 min = 15 min sostenidos). */
  THRESHOLD_REPORTS: 3,
  /** Certificado: horas entre chequeos y días de anticipación de las alertas. */
  SSL_CHECK_HOURS: 12,
  SSL_ALERT_DAYS: Object.freeze([14, 3]),
  /** Retención: detalle 14 días; resumen por hora 13 meses (≈ 396 días). */
  RAW_RETENTION_DAYS: 14,
  HOURLY_RETENTION_DAYS: 396,
  /**
   * Rangos de las gráficas: hasta 7 días con el detalle, hasta 30 por hora y
   * más largos por día (≤ 365 puntos; días en la zona de la empresa).
   */
  RANGES: Object.freeze({ '24h': 1, '7d': 7, '30d': 30, '90d': 90, '1y': 365 }),
  RAW_MAX_DAYS: 7,
  HOUR_MAX_DAYS: 30,
  /** Umbrales por defecto y límites permitidos (porcentaje). */
  DEFAULT_THRESHOLDS: Object.freeze({ cpuAlertPct: 90, memoryAlertPct: 90, diskAlertPct: 85 }),
  THRESHOLD_MIN: 50,
  THRESHOLD_MAX: 99,
  AGENT_VERSION: '1.0.0',
});
