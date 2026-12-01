import { addDays, dayLabel, monday } from './dates.js';
import { normalizeDays } from './view.js';

export const periodLabels = Object.freeze({ weekly: 'Semanal', fortnight: 'Quinzenal', monthly: 'Mensal' });

export function periodRange(reference, period) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(reference) || !Object.hasOwn(periodLabels, period)) throw Error('Período inválido.');
  if (period === 'weekly') {
    const start = monday(reference);
    return { start, end: addDays(start, 6) };
  }
  const first = reference.slice(0, 7) + '-01';
  const next = new Date(first + 'T12:00:00Z');
  next.setUTCMonth(next.getUTCMonth() + 1);
  const last = addDays(next.toISOString().slice(0, 10), -1);
  if (period === 'monthly') return { start: first, end: last };
  const firstHalf = Number(reference.slice(-2)) <= 15;
  return firstHalf ? { start: first, end: first.slice(0, 8) + '15' } : { start: first.slice(0, 8) + '16', end: last };
}

export function weeksInRange({ start, end }) {
  const blocks = [];
  for (let week = monday(start); week <= end; week = addDays(week, 7)) {
    const days = Array.from({ length: 7 }, (_, index) => ({ date: addDays(week, index), index }))
      .filter(({ date }) => date >= start && date <= end);
    blocks.push({ week, days });
  }
  return blocks;
}

export function planExport(range, records, sector = '') {
  return weeksInRange(range).map((block, i) => {
    const data = records[i];
    const rows = data.draft.assignments
      .filter((row) => !sector || row.sector === sector)
      .map(({ name, sector: group, days }) => ({
        name, sector: group, shifts: block.days.map(({ index }) => normalizeDays({ days })[index]),
      }));
    rows.sort((a,b) => a.sector.localeCompare(b.sector,'pt-BR') || a.name.localeCompare(b.name,'pt-BR'));
    return { ...block, rows, draft: !data.record, label: `${dayLabel(block.days[0].date)} a ${dayLabel(block.days.at(-1).date)}` };
  });
}
