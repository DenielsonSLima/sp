import { escapeHtml as escape } from '../../../shared/ui.js';
import { icon } from '../../../shared/icons.js';
import { loadAbsences, loadStaff } from '../queries.js';
import { watchStaff } from '../realtime.js';
import { saveAbsence, staffError } from '../services.js';
import { createAdjustmentDialog } from './dialog.js';

const kinds = { vacation: 'Férias', medical: 'Atestado', absence: 'Afastamento' };
const dateFormatter = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeZone: 'UTC' });

function absenceDetails(absence) {
  const dateLabel = (date) => dateFormatter.format(new Date(`${date}T00:00:00Z`));
  const period = `${dateLabel(absence.startDate)} a ${dateLabel(absence.endDate)}`;
  return `<li><div><strong>${escape(absence.employeeName)}</strong>
    <p>${escape(kinds[absence.kind])} · ${period}</p></div>
    <span class="schedule-model-state${absence.active ? ' is-active' : ''}">${absence.active ? 'Ativo' : 'Inativo'}</span>
    <button class="button secondary" type="button" data-edit-absence="${escape(absence.id)}" aria-label="Editar ${escape(kinds[absence.kind])} de ${escape(absence.employeeName)}, ${period}">Editar</button></li>`;
}

export function openAbsences(host, { from, to, current = () => host.isConnected, onClose, onSaved } = {}) {
  let saving = false;
  let disposed = false;
  let requestId = 0;
  let editing = null;
  let absences = [];
  let employees = [];
  const options = Object.entries(kinds).map(([key, label]) => `<option value="${key}">${label}</option>`).join('');
  const view = createAdjustmentDialog(host, {
    title: 'Afastamentos',
    canClose: () => !saving,
    onClose: () => { stop(); onClose?.(); },
    content: `<div class="adjustment-body">
      <div class="adjustment-toolbar">
        <label>Períodos exibidos<select data-absence-range><option value="week">Semana selecionada</option><option value="all">Todos os períodos</option></select></label>
        <button class="button primary" type="button" data-new-absence disabled>${icon('plus')} Novo período</button>
      </div>
      <p class="adjustment-feedback" data-absence-status role="status">Carregando períodos…</p>
      <div data-absence-list></div>
      <form class="adjustment-absence-form" hidden>
        <h3 data-absence-form-title>Novo período</h3>
        <fieldset class="adjustment-inputs" aria-label="Dados do período">
          <label>Funcionário<select name="employeeId" required></select></label>
          <label>Tipo<select name="kind" required>${options}</select></label>
          <label>Data inicial<input type="date" name="startDate" required></label>
          <label>Data final<input type="date" name="endDate" required></label>
          <label class="settings-check"><input type="checkbox" name="active">Período ativo</label>
        </fieldset>
        <p class="form-dialog-error" data-absence-error role="alert"></p>
        <div class="settings-actions"><button class="button primary" type="submit">Salvar período</button>
          <button class="button secondary" type="button" data-cancel-absence>Cancelar edição</button></div>
      </form>
    </div>`,
  });
  const { dialog } = view;
  const create = dialog.querySelector('[data-new-absence]');
  const range = dialog.querySelector('[data-absence-range]');
  const list = dialog.querySelector('[data-absence-list]');
  const status = dialog.querySelector('[data-absence-status]');
  const form = dialog.querySelector('form');
  const fieldset = form.querySelector('fieldset');
  const submit = form.querySelector('[type=submit]');
  const cancel = form.querySelector('[data-cancel-absence]');
  const error = form.querySelector('[data-absence-error]');
  if (!from && !to) range.value = 'all';

  function openPeriod(period = null) {
    editing = period;
    form.reset();
    form.querySelector('[data-absence-form-title]').textContent = period ? 'Editar período' : 'Novo período';
    const choices = employees.filter(({ id, active }) => active || id === period?.employeeId);
    form.elements.employeeId.replaceChildren(new Option('Selecione o funcionário', ''),
      ...choices.map(({ id, name }) => new Option(name, id)));
    form.elements.employeeId.value = period?.employeeId ?? '';
    form.elements.kind.value = period?.kind ?? 'vacation';
    form.elements.startDate.value = period?.startDate ?? from ?? '';
    form.elements.endDate.value = period?.endDate ?? from ?? '';
    form.elements.active.checked = period?.active ?? true;
    error.textContent = '';
    form.hidden = false;
    form.elements.startDate.focus();
  }

  function closeEditor() {
    const id = editing?.id;
    editing = null;
    form.hidden = true;
    form.reset();
    error.textContent = '';
    const prior = [...list.querySelectorAll('[data-edit-absence]')].find((button) => button.dataset.editAbsence === id);
    (prior || create).focus();
  }

  async function refresh(message) {
    if (disposed || !current()) return;
    const request = ++requestId;
    const byWeek = range.value === 'week';
    try {
      const [rows, staff] = await Promise.all([loadAbsences(byWeek ? from : null, byWeek ? to : null), loadStaff()]);
      if (disposed || !current() || request !== requestId) return;
      absences = rows;
      employees = staff.employees;
      create.disabled = saving || !employees.some(({ active }) => active);
      const previouslyFocused = dialog.ownerDocument.activeElement?.dataset.editAbsence;
      list.innerHTML = absences.length ? `<ul class="adjustment-list">${absences.map(absenceDetails).join('')}</ul>`
        : '<p class="settings-helper">Nenhum período neste intervalo.</p>';
      status.textContent = message || '';
      if (previouslyFocused) {
        [...list.querySelectorAll('[data-edit-absence]')].find((button) => button.dataset.editAbsence === previouslyFocused)?.focus();
      }
      const latest = editing && absences.find(({ id }) => id === editing.id);
      if (latest && latest._version !== editing._version && !saving) {
        error.textContent = 'Este período mudou em outra sessão. Seus campos foram preservados. Reabra a edição para conferir a versão atual.';
      }
    } catch (failure) {
      if (!disposed && current() && request === requestId) status.textContent = staffError(failure);
    }
  }

  create.onclick = () => openPeriod();
  range.onchange = () => { void refresh(); };
  list.onclick = (event) => {
    const selected = event.target.closest('[data-edit-absence]')?.dataset.editAbsence;
    const absence = absences.find(({ id }) => id === selected);
    if (absence && !saving) openPeriod(absence);
  };
  cancel.onclick = () => { if (!saving) closeEditor(); };
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (saving || disposed || !current()) return;
    const values = new FormData(form);
    const record = {
      ...(editing ? { id: editing.id } : {}),
      employeeId: values.get('employeeId'), kind: values.get('kind'),
      startDate: values.get('startDate'), endDate: values.get('endDate'), active: values.has('active'),
    };
    saving = fieldset.disabled = range.disabled = create.disabled = submit.disabled = cancel.disabled = view.closeButton.disabled = true;
    error.textContent = '';
    try {
      await saveAbsence(record, editing?._version ?? null);
      if (disposed || !current()) return;
      closeEditor();
      await refresh('Período salvo.');
      if (!disposed && current()) onSaved?.();
    } catch (failure) {
      if (!disposed && current()) error.textContent = staffError(failure);
    } finally {
      saving = fieldset.disabled = range.disabled = submit.disabled = cancel.disabled = view.closeButton.disabled = false;
      create.disabled = !employees.some(({ active }) => active);
      if (form.hidden && !dialog.contains(dialog.ownerDocument.activeElement)) (create.disabled ? range : create).focus();
    }
  };

  const unwatch = watchStaff(() => { if (!saving) void refresh(); });
  function stop() {
    disposed = true;
    requestId++;
    unwatch();
  }
  void refresh();
  return () => { stop(); view.dispose(); };
}
