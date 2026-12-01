import { watchResource } from '../../../shared/data/resource-watch.js';

export const watchEmployees = (root, refresh) => watchResource(root, 'employees', refresh);
