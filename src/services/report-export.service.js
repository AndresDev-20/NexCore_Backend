'use strict';

/**
 * Exportación de reportes a Excel y PDF (Fase 27, tarea 27.5).
 *
 * El archivo se arma con la MISMA tabla que devuelve GET /reports/:key (no hay
 * un segundo cálculo): report.service.run → encabezado (empresa, filtros con
 * nombres, quién y cuándo) → generador de Excel o PDF. Exige reports.export
 * además del permiso del reporte, tiene un límite de filas y cada exportación
 * queda en la auditoría (action 'report.exported').
 */
const { QueryTypes } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, Company, User } = require('../api/models');
const audit = require('./audit.service');
const reportService = require('./report.service');
const { toXlsx } = require('./report-xlsx.service');
const { toPdf } = require('./report-pdf.service');
const { formatDateOnly } = require('../utils/dates');

/** Más filas no caben en un PDF legible; en Excel, que filtren el período. (Objeto para que las pruebas lo ajusten.) */
const LIMITS = { maxRows: 5000 };

const FORMATS = {
  xlsx: { contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', build: toXlsx },
  pdf: { contentType: 'application/pdf', build: toPdf },
};

/** Etiqueta y tabla de cada filtro que es un identificador (para mostrar el nombre, no el id). */
const ID_FILTERS = {
  clientId: { label: 'Cliente', sql: 'SELECT name AS label FROM clients WHERE company_id = :companyId AND id = :id' },
  vendorId: { label: 'Proveedor', sql: 'SELECT name AS label FROM vendors WHERE company_id = :companyId AND id = :id' },
  projectId: { label: 'Proyecto', sql: "SELECT CONCAT(code, ' · ', name) AS label FROM projects WHERE company_id = :companyId AND id = :id" },
  categoryId: { label: 'Categoría', sql: 'SELECT name AS label FROM categories WHERE company_id = :companyId AND id = :id' },
  employeeId: { label: 'Colaborador', sql: 'SELECT full_name AS label FROM employees WHERE company_id = :companyId AND id = :id' },
  userId: { label: 'Usuario', sql: 'SELECT full_name AS label FROM users WHERE company_id = :companyId AND id = :id' },
};

/** Los filtros aplicados en lenguaje de negocio: [{ label, value }]. */
async function describeFilters(companyId, report) {
  const { appliedFilters: f } = report;
  const lines = [];
  if (f.dateFrom && f.dateTo) lines.push({ label: 'Período', value: `${formatDateOnly(f.dateFrom)} a ${formatDateOnly(f.dateTo)}` });
  else lines.push({ label: 'Corte', value: `Hoy, ${formatDateOnly(report.generatedOn)}` });
  if (f.groupBy && report.groupBy) {
    lines.push({ label: 'Agrupado por', value: report.groupBy.options.find((o) => o.value === f.groupBy)?.label ?? f.groupBy });
  }
  for (const [field, def] of Object.entries(ID_FILTERS)) {
    if (!f[field]) continue;
    const [row] = await sequelize.query(def.sql, { replacements: { companyId, id: f[field] }, type: QueryTypes.SELECT });
    lines.push({ label: def.label, value: row?.label ?? 'No encontrado' });
  }
  return lines;
}

/**
 * GET /reports/:key/export?format=xlsx|pdf&…filtros
 * @returns {{ buffer: Buffer, filename: string, contentType: string }}
 */
async function exportReport(companyId, key, format, filters, access, actor) {
  const output = FORMATS[format];
  if (!output) throw AppError.validation([{ field: 'format', location: 'query', message: 'El formato debe ser xlsx o pdf' }]);

  const report = await reportService.run(companyId, key, filters, access);
  if (report.rows.length > LIMITS.maxRows) {
    // Los reportes con período se acotan por fechas; los de corte a hoy, con sus filtros o agrupando.
    const hasPeriod = report.filters.includes('dateFrom');
    throw AppError.validation(
      [
        {
          field: hasPeriod ? 'dateFrom' : 'groupBy',
          location: 'query',
          message: `El reporte tiene ${report.rows.length} filas; se pueden exportar hasta ${LIMITS.maxRows}. ${hasPeriod ? 'Acorta el período o filtra.' : 'Filtra o agrúpalo para tener menos filas.'}`,
        },
      ],
      'El reporte es demasiado grande para exportarlo'
    );
  }

  const [company, user] = await Promise.all([
    Company.findByPk(companyId, { attributes: ['name', 'legalName', 'taxId', 'timezone'] }),
    User.findByPk(actor.userId, { attributes: ['fullName'], paranoid: false }),
  ]);
  const generatedAt = new Date(report.generatedAt);
  const generatedOn = new Intl.DateTimeFormat('en-CA', { timeZone: company.timezone }).format(generatedAt);
  const header = {
    company: company.legalName || company.name,
    taxId: company.taxId,
    title: report.title,
    description: report.description,
    filters: await describeFilters(companyId, { ...report, generatedOn }),
    generatedBy: user?.fullName ?? 'Usuario',
    generatedAt: new Intl.DateTimeFormat('es-CO', { dateStyle: 'long', timeStyle: 'short', timeZone: company.timezone }).format(generatedAt),
    baseCurrency: report.baseCurrency,
  };

  const buffer = await output.build({ header, report });

  await audit.record({
    ...actor,
    action: 'report.exported',
    entityType: 'report',
    entityId: key,
    newValues: { format, filters: report.appliedFilters, rows: report.rows.length },
  });

  return { buffer, contentType: output.contentType, filename: `nexcore-${key}-${generatedOn}.${format}` };
}

module.exports = { exportReport, LIMITS };
