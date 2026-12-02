import { escapeHtml as escape } from '../../../shared/ui.js';
import { shortDayLabel } from '../views/week-dates.js';
import { createAdjustmentDialog } from './dialog.js';

export function changesForExchange(draft, first, second) {
  if (first.employeeId === second.employeeId) throw Error('Selecione turnos de funcionários diferentes.');
  const changed = (slot, value) => ({
    employeeId: slot.employeeId,
    originalDay: slot.originalDay,
    replacementDay: { ...value, date: slot.originalDay.date },
  });
  if (first.day.date === second.day.date) return [changed(first, second.day), changed(second, first.day)];

  const destination = (slot, date) => {
    const employee = draft.snapshot.entries.find((entry) => entry.employeeId === slot.employeeId);
    const originalDay = employee.days.find((day) => day.date === date);
    if (!originalDay) throw Error('O turno está fora da semana selecionada.');
    return { ...slot, originalDay, day: draft.getDay(slot.employeeId, originalDay) };
  };
  const firstDestination = destination(first, second.day.date);
  const secondDestination = destination(second, first.day.date);
  for (const { employeeName, day } of [firstDestination, secondDestination]) {
    if (day.status === 'work') throw Error(`${employeeName} já tem um turno em ${shortDayLabel(day.date)}.`);
    if (day.status !== 'off' && day.status !== 'unassigned') {
      throw Error(`${employeeName} está indisponível em ${shortDayLabel(day.date)}.`);
    }
  }
  return [
    changed(first, secondDestination.day), changed(secondDestination, first.day),
    changed(second, firstDestination.day), changed(firstDestination, second.day),
  ];
}

export function openShiftExchange(host, { draft, onApply, onClose }) {
  const shifts = draft.snapshot.entries.flatMap(({ employeeId, employeeName, days }) => days.map((originalDay) => ({
    employeeId, employeeName, originalDay, day: draft.getDay(employeeId, originalDay),
  })).filter(({ day }) => day.status === 'work' && day.start && day.end));
  const shiftOptions = shifts.map(({ employeeName, day }, index) =>
    `<option value="${index}">${escape(employeeName)} · ${shortDayLabel(day.date)} · ${escape(day.start)}–${escape(day.end)}</option>`).join('');
  const available = new Set(shifts.map(({ employeeId }) => employeeId)).size >= 2;
  const view = createAdjustmentDialog(host, { title: 'Trocar turnos', onClose, content: available ? `
    <form class="adjustment-body">
      <div class="adjustment-inputs adjustment-shifts">
        <label>Primeiro turno<select name="first" required data-searchable="true"><option value="">Selecione um turno</option>${shiftOptions}</select></label>
        <label>Segundo turno<select name="second" required data-searchable="true"><option value="">Selecione um turno</option>${shiftOptions}</select></label>
      </div>
      <p class="adjustment-feedback" data-exchange-preview role="status"></p>
      <p class="form-dialog-error" data-exchange-error role="alert"></p>
      <div class="settings-actions"><button class="button primary" type="submit" disabled>Aplicar no rascunho</button>
        <button class="button secondary" type="button" data-cancel-exchange>Cancelar</button></div>
    </form>` : '<div class="adjustment-body"><p>Selecione uma semana com turnos atribuídos a pelo menos dois funcionários.</p></div>',
  });
  if (!available) return view.dispose;
  const form = view.dialog.querySelector('form');
  const apply = form.querySelector('[type=submit]');
  const preview = form.querySelector('[data-exchange-preview]');
  const error = form.querySelector('[data-exchange-error]');
  let changes;

  form.onchange = () => {
    const first = form.elements.first.value;
    const second = form.elements.second.value;
    changes = undefined;
    error.textContent = '';
    preview.textContent = '';
    if (first !== '' && second !== '') {
      const a = shifts[Number(first)];
      const b = shifts[Number(second)];
      try {
        changes = changesForExchange(draft, a, b);
        preview.textContent = `${a.employeeName} assume o turno de ${shortDayLabel(b.day.date)} das ${b.day.start} às ${b.day.end}. ${b.employeeName} assume o turno de ${shortDayLabel(a.day.date)} das ${a.day.start} às ${a.day.end}.`;
      } catch (failure) {
        error.textContent = failure.message;
      }
    }
    apply.disabled = !changes;
  };
  form.querySelector('[data-cancel-exchange]').onclick = view.close;
  form.onsubmit = (event) => {
    event.preventDefault();
    if (!changes) return;
    onApply(changes);
    view.close();
  };
  return view.dispose;
}
