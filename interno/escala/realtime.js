import { watchResource, watchResources } from '../../shared/data/resource-watch.js';

export const watchSchedule = (root, refresh) => watchResources(root, ['employees', 'staff_schedules', 'staff_settings'], refresh);
export const watchRules = (root, refresh) => watchResource(root, 'staff_settings', refresh);
