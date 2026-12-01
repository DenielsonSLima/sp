import { scheduleService } from './services.js';

export async function loadWeek(week) {
  const record = await scheduleService.get(week);
  return { record, draft: record ?? await scheduleService.preview(week) };
}
