import { calculate, listRecords, saveRecord } from '../../../shared/data/api.js';

export const employeeService = {
  list: () => listRecords('employees'),
  details: (id) => calculate('staff_employee_details', { id }),
  save: (employee) => saveRecord('employees', employee),
};
