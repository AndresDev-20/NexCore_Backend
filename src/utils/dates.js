'use strict';

/**
 * Fechas de calendario (YYYY-MM-DD) sin conversiones de zona horaria
 * accidentales. "Hoy" depende de la zona horaria de la empresa.
 */

/** Fecha de hoy en una zona horaria: todayIn('America/Bogota') → '2026-11-19' */
function todayIn(timeZone) {
  // en-CA formatea como YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date());
}

/** addDays('2026-11-30', 1) → '2026-12-01' */
function addDays(dateOnly, days) {
  const [year, month, day] = dateOnly.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return date.toISOString().slice(0, 10);
}

/** Días entre dos fechas de calendario (b - a). */
function daysBetween(a, b) {
  const toUtc = (value) => {
    const [year, month, day] = value.split('-').map(Number);
    return Date.UTC(year, month - 1, day);
  };
  return Math.round((toUtc(b) - toUtc(a)) / 86_400_000);
}

/**
 * addMonths('2026-01-31', 1) → '2026-02-28' (si el día no existe en el mes de
 * destino, se usa el último día de ese mes).
 */
function addMonths(dateOnly, months) {
  const [year, month, day] = dateOnly.split('-').map(Number);
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return target.toISOString().slice(0, 10);
}

/** Fecha de calendario de un instante en una zona horaria: dateIn(new Date('2026-11-20T03:00Z'), 'America/Bogota') → '2026-11-19' */
function dateIn(instant, timeZone) {
  return new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(instant));
}

const longDate = new Intl.DateTimeFormat('es-CO', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** 'YYYY-MM-DD' → '25 nov 2026' (para textos que lee una persona: conceptos, avisos, motivos). */
function formatDateOnly(dateOnly) {
  const [year, month, day] = dateOnly.split('-').map(Number);
  return longDate.format(new Date(Date.UTC(year, month - 1, day))).replace('.', '');
}

/**
 * Minutos que la zona está adelantada (+) o atrasada (−) respecto de UTC en un
 * instante: 'America/Bogota' → −300.
 */
function offsetMinutes(timeZone, instant = new Date()) {
  const name = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' })
    .formatToParts(instant)
    .find((p) => p.type === 'timeZoneName').value; // 'GMT-05:00' o 'GMT'
  const match = /GMT([+-])(\d{2}):(\d{2})/.exec(name);
  if (!match) return 0;
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  return match[1] === '-' ? -minutes : minutes;
}

/** Inicio del día 'YYYY-MM-DD' en la zona horaria, como instante: ('2026-11-01', 'America/Bogota') → 2026-11-01T05:00:00Z. */
function startOfDayIn(dateOnly, timeZone) {
  const [year, month, day] = dateOnly.split('-').map(Number);
  const guess = new Date(Date.UTC(year, month - 1, day));
  return new Date(guess.getTime() - offsetMinutes(timeZone, guess) * 60_000);
}

module.exports = { todayIn, dateIn, addDays, daysBetween, addMonths, formatDateOnly, offsetMinutes, startOfDayIn };
