export const defaultRule = Object.freeze({
  weekdayOpen: 420, weekdayClose: 1140, sundayOpen: 420, sundayClose: 780,
  weeklyMinutes: 2520, blockedDays: Object.freeze([0, 5]), minimum: 1,
});
export const ruleFor = (settings, sector) => ({
  ...defaultRule, ...settings?.common, ...settings?.sectors?.[sector],
});
export const timeValue = (n) => Number.isInteger(n)
  ? `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}` : '';
export const parseTime = (value) => value ? Number(value.slice(0, 2)) * 60 + Number(value.slice(3)) : null;
export const displayDuration = (n) => `${Math.floor(n / 60)}h${n % 60 ? String(n % 60).padStart(2, '0') : ''}`;
export const oldShift = (code) => ({
  open: { start: 420, end: 900, breakStart: 690, breakEnd: 750 },
  middle: { start: 540, end: 1020, breakStart: 780, breakEnd: 840 },
  close: { start: 660, end: 1140, breakStart: 840, breakEnd: 900 },
})[code] ?? null;
