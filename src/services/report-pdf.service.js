'use strict';

/**
 * Reporte → PDF con pdfkit (Fase 27, tarea 27.5).
 *
 * A4 (horizontal si hay más de 5 columnas), encabezado con empresa, título,
 * filtros y quién lo generó; tabla con el encabezado repetido en cada página,
 * filas alternadas, totales en negrita, notas y pie con «Página n de N».
 * Los textos se formatean con report-format.helpers (importes exactos desde el
 * texto decimal). Las fuentes estándar del PDF solo tienen el alfabeto
 * occidental (WinAnsi): los caracteres fuera de él se reemplazan.
 */
const PDFDocument = require('pdfkit');
const { cellText, isNumeric } = require('./report-format.helpers');

const COLORS = { navy: '#010B23', blue: '#006CFF', text: '#1B2433', muted: '#5A6678', border: '#D5DCE6', zebra: '#F4F7FA', totals: '#E6EDF5' };
const MARGIN = 36;
const ROW_HEIGHT = 16;
const FONT_SIZE = 8;

/** Caracteres de Windows-1252 fuera de Latin-1 que las fuentes estándar sí tienen. */
const CP1252_EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ');
const REPLACEMENTS = { '−': '-', '≤': '<=', '≥': '>=', '≈': '~', '→': '->', ' ': ' ', ' ': ' ' };

/** Texto apto para las fuentes estándar del PDF. */
function safe(text) {
  return [...String(text ?? '')]
    .map((ch) => {
      if (REPLACEMENTS[ch]) return REPLACEMENTS[ch];
      const code = ch.codePointAt(0);
      if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || CP1252_EXTRA.has(ch) || ch === '\n') return ch;
      return '?';
    })
    .join('');
}

/** Anchos de columna según el largo del contenido, ajustados al ancho útil. */
function columnWidths(doc, columns, texts, usable) {
  doc.font('Helvetica').fontSize(FONT_SIZE);
  const natural = columns.map((column, i) => {
    const longest = texts.reduce((max, row) => Math.max(max, doc.widthOfString(row[i])), 0);
    // El encabezado puede ir en dos líneas, pero sin partir palabras.
    doc.font('Helvetica-Bold');
    const label = safe(column.label);
    const head = Math.max(doc.widthOfString(label) / 1.8, ...label.split(/\s+/).map((word) => doc.widthOfString(word)));
    doc.font('Helvetica');
    return Math.min(220, Math.max(40, longest, head) + 10);
  });
  const total = natural.reduce((a, b) => a + b, 0);
  return natural.map((w) => (w * usable) / total);
}

function toPdf({ header, report }) {
  const { columns } = report;
  const landscape = columns.length > 5;
  const doc = new PDFDocument({
    size: 'A4',
    layout: landscape ? 'landscape' : 'portrait',
    margins: { top: MARGIN, bottom: MARGIN, left: MARGIN, right: MARGIN },
    bufferPages: true,
    info: { Title: safe(header.title), Author: safe(header.company), Creator: 'NexCore' },
  });
  const chunks = [];
  doc.on('data', (chunk) => chunks.push(chunk));
  const done = new Promise((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const left = MARGIN;
  const usable = doc.page.width - MARGIN * 2;
  const bottom = () => doc.page.height - MARGIN - 18; // deja lugar al pie

  // Encabezado del documento.
  doc.rect(0, 0, doc.page.width, 6).fill(COLORS.blue);
  doc.fillColor(COLORS.navy).font('Helvetica-Bold').fontSize(16).text(safe(header.title), left, MARGIN);
  doc.moveDown(0.2).fillColor(COLORS.muted).font('Helvetica').fontSize(9);
  doc.text(safe([header.company, header.taxId ? `NIT ${header.taxId}` : null].filter(Boolean).join(' · ')));
  doc.text(safe(header.filters.map((f) => `${f.label}: ${f.value}`).join('   ·   ')));
  doc.text(safe(`Generado por ${header.generatedBy} el ${header.generatedAt} · Importes en ${header.baseCurrency} salvo que la columna indique otra moneda`));
  doc.moveDown(0.8);

  // Tabla.
  const texts = report.rows.map((row) => columns.map((c) => safe(cellText(c, row, report.baseCurrency))));
  const totalTexts = report.totals ? columns.map((c) => safe(cellText(c, report.totals, report.baseCurrency))) : null;
  const widths = columnWidths(doc, columns, totalTexts ? [...texts, totalTexts] : texts, usable);
  const xs = widths.reduce((acc, w, i) => [...acc, i === 0 ? left : acc[i - 1] + widths[i - 1]], []);

  const drawHead = () => {
    const y = doc.y;
    const height = ROW_HEIGHT * 2;
    doc.rect(left, y, usable, height).fill(COLORS.navy);
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(FONT_SIZE);
    columns.forEach((column, i) => {
      doc.text(safe(column.label), xs[i] + 4, y + 4, { width: widths[i] - 8, height: height - 6, align: isNumeric(column) ? 'right' : 'left', ellipsis: true });
    });
    doc.y = y + height;
  };

  const drawRow = (cells, { zebra = false, totals = false } = {}) => {
    if (doc.y + ROW_HEIGHT > bottom()) {
      doc.addPage();
      doc.y = MARGIN;
      drawHead();
    }
    const y = doc.y;
    if (totals) doc.rect(left, y, usable, ROW_HEIGHT).fill(COLORS.totals);
    else if (zebra) doc.rect(left, y, usable, ROW_HEIGHT).fill(COLORS.zebra);
    doc.fillColor(COLORS.text).font(totals ? 'Helvetica-Bold' : 'Helvetica').fontSize(FONT_SIZE);
    columns.forEach((column, i) => {
      // Una sola línea: lo que no cabe se corta con «…» (el texto completo está en el Excel).
      doc.text(cells[i], xs[i] + 4, y + 4, { width: widths[i] - 8, height: ROW_HEIGHT - 6, align: isNumeric(column) ? 'right' : 'left', ellipsis: true });
    });
    doc.moveTo(left, y + ROW_HEIGHT).lineTo(left + usable, y + ROW_HEIGHT).lineWidth(0.5).strokeColor(COLORS.border).stroke();
    doc.y = y + ROW_HEIGHT;
  };

  drawHead();
  texts.forEach((cells, index) => drawRow(cells, { zebra: index % 2 === 1 }));
  if (!texts.length) {
    doc.fillColor(COLORS.muted).font('Helvetica-Oblique').fontSize(9).text('Sin datos para los filtros elegidos.', left, doc.y + 6);
  }
  if (totalTexts) drawRow(totalTexts, { totals: true });

  // Notas.
  if (report.notes.length) {
    doc.y += 14;
    if (doc.y > bottom() - 40) {
      doc.addPage();
      doc.y = MARGIN;
    }
    doc.fillColor(COLORS.navy).font('Helvetica-Bold').fontSize(9).text('Notas', left, doc.y);
    doc.fillColor(COLORS.muted).font('Helvetica').fontSize(8);
    for (const note of report.notes) doc.moveDown(0.2).text(safe(`• ${note}`), left, doc.y, { width: usable });
  }
  doc.moveDown(0.6).font('Helvetica-Oblique').fontSize(7.5).fillColor(COLORS.muted)
    .text('Control gerencial interno de NexCore: no reemplaza la contabilidad oficial ni la facturación electrónica.', left, doc.y, { width: usable });

  // Pie con número de página.
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i += 1) {
    doc.switchToPage(range.start + i);
    // Escribir dentro del margen inferior haría que pdfkit agregue una página.
    doc.page.margins.bottom = 0;
    const y = doc.page.height - MARGIN + 6;
    doc.font('Helvetica').fontSize(7.5).fillColor(COLORS.muted);
    doc.text(safe(`NexCore · ${header.title}`), left, y, { width: usable / 2, lineBreak: false });
    doc.text(`Página ${i + 1} de ${range.count}`, left + usable / 2, y, { width: usable / 2, align: 'right', lineBreak: false });
  }

  doc.end();
  return done;
}

module.exports = { toPdf, safe };
