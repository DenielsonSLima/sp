import { watchResources } from '../../shared/data/resource-watch.js';

export const watchSchedule = (root, refresh) => watchResources(root, ['employees', 'staff_schedules'], refresh);
