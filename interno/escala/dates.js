const dateFormat = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', day: '2-digit', month: '2-digit' });
const localDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Maceio', year: 'numeric', month: '2-digit', day: '2-digit' });
const asDate = (value) => new Date(`${value}T12:00:00Z`);

export function addDays(value, days) {
  const date = asDate(value);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export const today = () => localDate.format(new Date());

export function monday(value = today()) {
  return addDays(value, -(asDate(value).getUTCDay() + 6) % 7);
}

export const dayLabel = (value) => dateFormat.format(asDate(value));
export const weekdays = Object.freeze(['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado', 'Domingo']);
export const hours = (minutes) => `${Math.floor(minutes / 60)}h${minutes % 60 ? String(minutes % 60).padStart(2, '0') : ''}`;
