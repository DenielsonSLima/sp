import { escapeHtml as escape } from '../../../shared/ui.js';
import { scheduleStatuses } from '../hooks/use-week-draft.js';
import { longDayLabel } from './week-dates.js';

export function openDayEditor(host, { entry, day, onApply, onClose }) {
  const dialog = host.ownerDocument.createElement('dialog');
  dialog.className = 'schedule-dialog';
  dialog.setAttribute('aria-labelledby', 'schedule-day-title');
  dialog.innerHTML = `
    <form class="schedule-form">
      <header>
        <p>${escape(longDayLabel(day.date))}</p>
        <h2 id="schedule-day-title">${escape(entry.employeeName)}</h2>
      </header>
      <fieldset class="schedule-options">
        <legend>Situação</legend>
        ${Object.entries(scheduleStatuses).map(([value, label]) => `
          <label>
            <input type="radio" name="status" value="${value}"${day.status === value ? ' checked' : ''} required>
            <span>${label}</span>
          </label>`).join('')}
      </fieldset>
      <div class="schedule-hours" data-schedule-hours>
        <label>Início<input type="time" name="start" value="${escape(day.start ? String(day.start).slice(0, 5) : '')}" required></label>
        <label>Fim<input type="time" name="end" value="${escape(day.end ? String(day.end).slice(0, 5) : '')}" required></label>
        <label>Intervalo em minutos<input type="number" name="breakMinutes" min="0" step="1" value="${escape(day.breakMinutes ?? 0)}" required></label>
      </div>
      <footer>
        <button class="button secondary" type="button" data-schedule-cancel>Cancelar</button>
        <button class="button primary" type="submit">Aplicar no rascunho</button>
      </footer>
    </form>`;
  const form = dialog.querySelector('form');
  const hours = form.querySelector('[data-schedule-hours]');
  const controls = ['start', 'end', 'breakMinutes'].map(name => form.elements.namedItem(name));
  function syncHours() {
    const working = form.elements.namedItem('status').value === 'work';
    hours.hidden = !working;
    controls.forEach(control => { control.disabled = !working; });
  }
  function finish() {
    dialog.close();
    dialog.remove();
    onClose();
  }
  form.addEventListener('change', syncHours);
  form.addEventListener('submit', event => {
    event.preventDefault();
    const fields = new FormData(form);
    onApply({
      status: fields.get('status'),
      start: fields.get('start'),
      end: fields.get('end'),
      breakMinutes: Number(fields.get('breakMinutes') ?? 0),
    });
    finish();
  });
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    finish();
  });
  dialog.querySelector('[data-schedule-cancel]').addEventListener('click', finish);
  syncHours();
  host.append(dialog);
  dialog.showModal();
  form.querySelector('[name=status]:checked')?.focus();
  return () => {
    dialog.close();
    dialog.remove();
  };
}

export function confirmScheduleDiscard(host, discard, onClose) {
  const dialog = host.ownerDocument.createElement('dialog');
  dialog.className = 'schedule-dialog schedule-discard';
  dialog.setAttribute('aria-labelledby', 'schedule-discard-title');
  dialog.innerHTML = `
    <h2 id="schedule-discard-title">Descartar alterações?</h2>
    <p>As alterações desta semana no rascunho serão perdidas.</p>
    <form method="dialog">
      <footer>
        <button class="button secondary" type="submit" value="cancel" autofocus>Continuar editando</button>
        <button class="button primary" type="submit" value="discard">Descartar alterações</button>
      </footer>
    </form>`;
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (dialog.returnValue === 'discard') discard();
    onClose();
  }, { once: true });
  host.append(dialog);
  dialog.showModal();
  return () => {
    dialog.close();
    dialog.remove();
  };
}
