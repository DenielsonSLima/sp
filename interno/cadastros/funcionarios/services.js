import { listRecords, saveRecord } from '../../../shared/data/api.js';

export const employeeService = {
  list: () => listRecords('employees'),
  save: (employee) => saveRecord('employees', employee),
};
