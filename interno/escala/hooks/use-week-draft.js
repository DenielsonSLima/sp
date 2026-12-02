export const scheduleStatuses = {
  work: 'Trabalho',
  off: 'Folga',
  unavailable: 'Indisponível',
  unassigned: 'Sem escala',
};

const slotKey = (employeeId, date) => `${employeeId}/${date}`;
const timeInput = value => value ? String(value).slice(0, 5) : null;

function slotInput({ date, status, start, end, breakMinutes }) {
  if (status !== 'work') return { date, status, start: null, end: null, breakMinutes: 0 };
  return { date, status, start: timeInput(start), end: timeInput(end), breakMinutes: Number(breakMinutes) };
}

export function createWeekDraft(initial) {
  let snapshot = initial;
  const edits = new Map();
  const changedEmployees = new Set();
  return {
    get snapshot() { return snapshot; },
    get dirty() { return edits.size > 0; },
    hasEdits(employeeId) { return changedEmployees.has(employeeId); },
    getDay(employeeId, day) {
      const edit = edits.get(slotKey(employeeId, day.date));
      return edit ? { ...edit, edited: true } : day;
    },
    edit(employeeId, savedDay, next) {
      const key = slotKey(employeeId, savedDay.date);
      const normalized = slotInput({ ...next, date: savedDay.date });
      if (JSON.stringify(slotInput(savedDay)) === JSON.stringify(normalized)) edits.delete(key);
      else edits.set(key, normalized);
      const entry = snapshot.entries.find(row => row.employeeId === employeeId);
      if (entry.days.some(day => edits.has(slotKey(employeeId, day.date)))) changedEmployees.add(employeeId);
      else changedEmployees.delete(employeeId);
    },
    payload() {
      return snapshot.entries.map(entry => ({
        employeeId: entry.employeeId,
        days: entry.days.map(day => edits.get(slotKey(entry.employeeId, day.date)) ?? slotInput(day)),
      }));
    },
    replace(current) {
      snapshot = current;
      edits.clear();
      changedEmployees.clear();
    },
  };
}
