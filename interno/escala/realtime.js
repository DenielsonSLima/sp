import { subscribeResource } from '../../shared/data/api.js';

export const watchStaff = (callback) => subscribeResource('staff', callback);
