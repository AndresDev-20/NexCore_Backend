'use strict';

/**
 * Reporte → archivo de Excel (.xlsx) con exceljs (Fase 27, tarea 27.5).
 *
 * Encabezado (empresa, título, filtros, quién y cuándo), tabla con encabezados
 * fijos y filtro automático, fila de totales y notas. Los importes, números y
 * porcentajes van como NÚMEROS de Excel (para que se puedan sumar y filtrar)
 * con su formato: '"COP" #,##0.00', '0.0%'. Esa conversión ocurre solo aquí,
 * al escribir el archivo; los cálculos ya los hizo el servidor con decimales
 * exactos. Las fechas van como fechas de Excel y los meses como texto.
 */
const ExcelJS = require('exceljs');
const { currencyOf, monthText, isEmpty } = require('./report-format.helpers');

const COLORS = { navy: 'FF010B23', blue: 'FF006CFF', muted: 'FF5A6678', border: 'FFD5DCE6', totals: 'FFEEF3F8' };

/** Valor y formato de Excel de una celda. */
function excelCell(column, row, baseCurrency) {
  const value = row?.[column.key];
  if (isEmpty(value)) return { value: null };
  switch (column.type) {
    case 'money':
      return { value: Number(value), numFmt: `"${currencyOf(column, row, baseCurrency)}" #,##0.00;[Red]-"${currencyOf(column, row, baseCurrency)}" #,##0.00` };
    case 'number':
      return { value: Number(value), numFmt: Number.isInteger(Number(value)) ? '#,##0' : '#,##0.00' };
    case 'percent':
      return { value: Number(value), numFmt: '0.0%' };
    case 'date': {
      const [y, m, d] = String(value).slice(0, 10).split('-').map(Number);
      return { value: new Date(Date.UTC(y, m - 1, d)), numFmt: 'dd/mm/yyyy' };
    }
    case 'month':
      return { value: /^\d{4}-\d{2}$/.test(value) ? monthText(value) : String(value) };
    default:
      return { value: String(value) };
  }
}

/** Ancho de cada columna según su contenido (entre 10 y 48 caracteres). */
function widthOf(column, rows) {
  const longest = rows.reduce((max, row) => Math.max(max, String(row?.[column.key] ?? '').length), column.label.length);
  const extra = column.type === 'money' ? 8 : 2;
  return Math.min(48, Math.max(10, longest + extra));
}

async function toXlsx({ header, report }) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'NexCore';
  workbook.created = new Date(report.generatedAt);
  const sheet = workbook.addWorksheet(report.title.slice(0, 31), { views: [{ showGridLines: false }] });
  const { columns } = report;
  const lastColumn = Math.max(columns.length, 2);

  // Encabezado del documento.
  const titleRow = sheet.addRow([header.title]);
  titleRow.font = { size: 16, bold: true, color: { argb: COLORS.navy } };
  sheet.mergeCells(titleRow.number, 1, titleRow.number, lastColumn);
  const companyRow = sheet.addRow([[header.company, header.taxId ? `NIT ${header.taxId}` : null].filter(Boolean).join(' · ')]);
  companyRow.font = { size: 11, color: { argb: COLORS.muted } };
  sheet.mergeCells(companyRow.number, 1, companyRow.number, lastColumn);
  for (const filter of header.filters) {
    const row = sheet.addRow([`${filter.label}: ${filter.value}`]);
    row.font = { size: 10, color: { argb: COLORS.muted } };
    sheet.mergeCells(row.number, 1, row.number, lastColumn);
  }
  const meta = sheet.addRow([`Generado por ${header.generatedBy} el ${header.generatedAt} · Importes en ${header.baseCurrency} salvo que la columna indique otra moneda`]);
  meta.font = { size: 10, italic: true, color: { argb: COLORS.muted } };
  sheet.mergeCells(meta.number, 1, meta.number, lastColumn);
  sheet.addRow([]);

  // Tabla.
  const headRow = sheet.addRow(columns.map((c) => c.label));
  headRow.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.navy } };
    cell.alignment = { vertical: 'middle', wrapText: true };
  });
  headRow.height = 30;
  const firstDataRow = headRow.number + 1;

  for (const row of report.rows) {
    const excelRow = sheet.addRow(columns.map(() => null));
    columns.forEach((column, i) => {
      const { value, numFmt } = excelCell(column, row, report.baseCurrency);
      const cell = excelRow.getCell(i + 1);
      cell.value = value;
      if (numFmt) cell.numFmt = numFmt;
      cell.border = { bottom: { style: 'thin', color: { argb: COLORS.border } } };
    });
  }

  if (report.totals) {
    const totalsRow = sheet.addRow(columns.map(() => null));
    columns.forEach((column, i) => {
      const { value, numFmt } = excelCell(column, report.totals, report.baseCurrency);
      const cell = totalsRow.getCell(i + 1);
      cell.value = value;
      if (numFmt) cell.numFmt = numFmt;
      cell.font = { bold: true };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.totals } };
      cell.border = { top: { style: 'thin', color: { argb: COLORS.navy } } };
    });
  }

  if (!report.rows.length) {
    const empty = sheet.addRow(['Sin datos para los filtros elegidos.']);
    empty.font = { italic: true, color: { argb: COLORS.muted } };
  }

  // Filtro automático y encabezado fijo.
  if (report.rows.length) sheet.autoFilter = { from: { row: headRow.number, column: 1 }, to: { row: firstDataRow + report.rows.length - 1, column: columns.length } };
  sheet.views = [{ state: 'frozen', ySplit: headRow.number, showGridLines: false }];
  columns.forEach((column, i) => {
    sheet.getColumn(i + 1).width = widthOf(column, [...report.rows, report.totals ?? {}]);
  });

  // Notas.
  if (report.notes.length) {
    sheet.addRow([]);
    const title = sheet.addRow(['Notas']);
    title.font = { bold: true, color: { argb: COLORS.navy } };
    for (const note of report.notes) {
      const row = sheet.addRow([note]);
      row.font = { size: 10, color: { argb: COLORS.muted } };
      row.alignment = { wrapText: true, vertical: 'top' };
      sheet.mergeCells(row.number, 1, row.number, lastColumn);
      row.height = Math.min(90, 15 * Math.ceil(note.length / 110));
    }
  }
  const footer = sheet.addRow(['Control gerencial interno de NexCore: no reemplaza la contabilidad oficial ni la facturación electrónica.']);
  footer.font = { size: 9, italic: true, color: { argb: COLORS.muted } };

  return Buffer.from(await workbook.xlsx.writeBuffer());
}

module.exports = { toXlsx };
