import {
  getStaffWeek, listStaff, listStaffAbsences, saveStaffAbsence, saveStaffRecord, saveStaffWeek,
} from '../../shared/data/api.js';

export const getStaff = listStaff;
export const getWeek = getStaffWeek;
export const saveStaff = saveStaffRecord;
export const saveWeek = saveStaffWeek;
export const getAbsences = listStaffAbsences;
export const saveAbsence = saveStaffAbsence;

export function staffError(error) {
  if (error?.code === '42501') return 'Sua conta não tem acesso aos cadastros e à escala de funcionários.';
  if (error?.code === '40001') return 'O registro mudou desde que você o abriu. Confira a versão atual antes de salvar.';
  if (error?.status >= 500) return 'O servidor não respondeu à operação. Tente novamente.';
  return error?.message || 'Não foi possível concluir a operação.';
}
