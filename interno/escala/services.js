import { getRecord, saveRecord } from '../../shared/data/api.js';

export const scheduleService = {
  get: (week) => getRecord('staff_schedules', week),
  save: (schedule) => saveRecord('staff_schedules', schedule),
};
