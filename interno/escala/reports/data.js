import { shiftDay } from '../views/week-dates.js';

export const reportKinds = {
  week: 'Semanal',
  fortnight: '15 dias',
  month: 'Mensal',
};
export const allSectors = '*';
const withoutSector = 'unassigned';
const names = new Intl.Collator('pt-BR');
const knownStatuses = new Set(['work', 'off', 'unavailable', 'unassigned']);

function isIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T12:00:00Z`);
  return value.slice(0, 4) !== '0000' && Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function mondayFor(value) {
  const calendarDay = new Date(`${value}T12:00:00Z`).getUTCDay();
  return shiftDay(value, -((calendarDay + 6) % 7));
}

export function reportRange(kind, startWeek, date, month) {
  if (!Object.hasOwn(reportKinds, kind) || !isIsoDate(startWeek) || mondayFor(startWeek) !== startWeek) {
    throw new Error('Selecione uma semana válida para o relatório.');
  }
  let start = startWeek;
  let end = shiftDay(start, 6);
  if (kind === 'fortnight') {
    if (!isIsoDate(date)) throw new Error('Informe a data inicial para os 15 dias.');
    start = date;
    end = shiftDay(start, 14);
  }
  if (kind === 'month') {
    if (typeof month !== 'string' || !isIsoDate(`${month}-01`)) throw new Error('Informe um mês válido.');
    start = `${month}-01`;
    const [year, monthNumber] = month.split('-').map(Number);
    const lastDay = new Date(`${start}T12:00:00Z`);
    lastDay.setUTCFullYear(year, monthNumber, 0);
    end = lastDay.toISOString().slice(0, 10);
  }
  if (!isIsoDate(end) || end < start) throw new Error('O período está fora do calendário permitido.');
  const weeks = new Map();
  for (let day = start; ; day = shiftDay(day, 1)) {
    const week = mondayFor(day);
    if (!weeks.has(week)) weeks.set(week, { week, dates: [] });
    weeks.get(week).dates.push(day);
    if (day === end) break;
  }
  return { kind, start, end, weeks: [...weeks.values()] };
}

function projectDay(day) {
  const status = knownStatuses.has(day?.status) ? day.status : 'unassigned';
  return {
    status,
    start: typeof day?.start === 'string' ? day.start.slice(0, 5) : '',
    end: typeof day?.end === 'string' ? day.end.slice(0, 5) : '',
    breakMinutes: status === 'work' && Number.isFinite(day?.breakMinutes) ? day.breakMinutes : null,
  };
}

function projectEmployee(entry, dates) {
  const byDay = new Map(entry.days.map(day => [day.date, day]));
  return {
    name: String(entry.employeeName ?? ''),
    sectorId: String(entry.sectorId ?? withoutSector),
    sectorName: String(entry.sectorName || 'Sem setor'),
    days: dates.map(date => projectDay(byDay.get(date))),
    weeklyMinutes: Number.isFinite(entry.weeklyMinutes) ? entry.weeklyMinutes : null,
  };
}

export function prepareReportData(range, snapshots) {
  const byWeek = new Map(snapshots.map(snapshot => [snapshot?.week, snapshot]));
  const sectors = new Map();
  const sections = [];
  const missing = [];
  for (const week of range.weeks) {
    const snapshot = byWeek.get(week.week);
    if (!snapshot || !Array.isArray(snapshot.entries)) throw new Error('O servidor retornou uma escala incompleta.');
    if (snapshot._version == null) {
      missing.push({ start: week.dates[0], end: week.dates.at(-1) });
      continue;
    }
    const entries = snapshot.entries.map(entry => projectEmployee(entry, week.dates));
    for (const entry of entries) sectors.set(entry.sectorId, entry.sectorName);
    sections.push({ ...week, entries });
  }
  return {
    range,
    sections,
    missing,
    sectors: [...sectors].map(([id, name]) => ({ id, name })).sort((a, b) => names.compare(a.name, b.name)),
  };
}

export function selectReportSector(data, sectorId) {
  const sector = data.sectors.find(item => item.id === sectorId);
  if (sectorId !== allSectors && !sector) throw new Error('Selecione um setor presente nas escalas salvas.');
  return {
    ...data,
    sector,
    sections: data.sections.map(section => ({
      ...section,
      entries: sector ? section.entries.filter(entry => entry.sectorId === sector.id) : section.entries,
    })),
  };
}

export const fullDate = date => date.split('-').reverse().join('/');
export const formattedRange = (start, end) => start === end ? fullDate(start) : `${fullDate(start)} a ${fullDate(end)}`;
