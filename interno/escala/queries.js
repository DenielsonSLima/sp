import { loadEmployees } from '../cadastros/funcionarios/queries.js';
import { scheduleService } from './services.js';

export const loadWeek = (week) => Promise.all([loadEmployees(), scheduleService.get(week)]);
