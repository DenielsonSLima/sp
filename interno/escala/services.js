import { calculate, getRecord, saveRecord } from '../../shared/data/api.js';

export const scheduleService = {
  get: (week) => getRecord('staff_schedules', week),
  preview: (week) => calculate('staff_schedule_preview', { week }),
  save: (schedule) => saveRecord('staff_schedules', schedule),
  settings: () => getRecord('staff_settings', 'main'),
  saveSettings: (rules) => saveRecord('staff_settings', { ...rules, id: 'main' }),
};
