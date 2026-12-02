const timeZone = 'America/Maceio';
const isoParts = new Intl.DateTimeFormat('en-CA', {
  timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
});
const shortDate = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'UTC', day: '2-digit', month: '2-digit',
});
const longDate = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long',
});
const weekday = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', weekday: 'short' });
const dayDate = value => new Date(`${value}T12:00:00Z`);

export function shiftDay(value, amount) {
  const date = dayDate(value);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

export function currentMonday(now = new Date()) {
  const parts = Object.fromEntries(isoParts.formatToParts(now).map(({ type, value }) => [type, value]));
  const today = `${parts.year}-${parts.month}-${parts.day}`;
  return shiftDay(today, -((dayDate(today).getUTCDay() + 6) % 7));
}

export function weekDates(monday) {
  return Array.from({ length: 7 }, (_, offset) => shiftDay(monday, offset));
}

export const weekdayLabel = date => weekday.format(dayDate(date)).replace(/\.$/, '');
export const shortDayLabel = date => shortDate.format(dayDate(date));
export const longDayLabel = date => longDate.format(dayDate(date));
export const weekLabel = monday => {
  const sunday = shiftDay(monday, 6);
  const first = shortDayLabel(monday);
  const last = shortDayLabel(sunday);
  return monday.slice(0, 4) === sunday.slice(0, 4)
    ? `${first} a ${last}/${sunday.slice(0, 4)}`
    : `${first}/${monday.slice(0, 4)} a ${last}/${sunday.slice(0, 4)}`;
};
