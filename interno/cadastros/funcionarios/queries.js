import { employeeService } from './services.js';

export const employeeSectors = Object.freeze(['Caixa', 'Padaria', 'Açougue', 'Entregas', 'Reposição', 'Hortifruti', 'Outros']);
export const loadEmployees = async () => (await employeeService.list())
  .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
