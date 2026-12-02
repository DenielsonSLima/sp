import { bindFormDialog } from '../../../shared/form-dialog.js';
import { saveStaff, staffError } from '../../escala/services.js';

const days = [
  [1, 'Segunda-feira'], [2, 'Terça-feira'], [3, 'Quarta-feira'], [4, 'Quinta-feira'],
  [5, 'Sexta-feira'], [6, 'Sábado'], [7, 'Domingo'],
];
const defaultModel = {
  active: false,
  workingDays: 5,
  weeklyMinutes: 2520,
  openingHours: Object.fromEntries(days.map(([day]) => [day, { open: '07:00', close: day === 7 ? '13:00' : '19:00' }])),
  noOffDays: [1, 6],
};

function dayFields([day, name]) {
  return `<div class="schedule-day">
    <strong>${name}</strong>
    <label>Abertura<input name="open-${day}" type="time" aria-label="Abertura de ${name}"></label>
    <label>Fechamento<input name="close-${day}" type="time" aria-label="Fechamento de ${name}"></label>
    <label class="settings-check schedule-no-off"><input name="noOffDays" type="checkbox" value="${day}" aria-label="Bloquear folgas em ${name}">Sem folgas</label>
  </div>`;
}

export function bindModelForm(host, { current, onClose, onSave }) {
  const form = document.createElement('form');
  form.className = 'settings-form schedule-model-form';
  form.innerHTML = `<h3>Novo modelo de escala</h3>
    <fieldset class="schedule-inputs" aria-label="Dados do modelo">
      <div class="schedule-model-identity">
        <label>Nome do modelo<input name="name" maxlength="100" required></label>
        <label class="settings-check"><input name="active" type="checkbox" aria-describedby="schedule-active-help">Modelo ativo</label>
      </div>
      <p class="settings-helper" id="schedule-active-help">Ativar este modelo inativa o modelo atual.</p>
      <fieldset class="schedule-week">
        <legend>Jornada semanal</legend>
        <label>Dias de trabalho<select name="workingDays" required>
          <option value="5">5 dias · 5×2</option><option value="6">6 dias · 6×1</option>
        </select></label>
        <label>Horas<input name="hours" type="number" min="0" max="84" step="1" required></label>
        <label>Minutos<input name="minutes" type="number" min="0" max="59" step="1" required></label>
        <div class="schedule-week-presets" role="group" aria-label="Jornadas predefinidas">
          <button class="button secondary" type="button" data-weekly-preset="42" aria-pressed="false">42 horas</button>
          <button class="button secondary" type="button" data-weekly-preset="40" aria-pressed="false">40 horas</button>
        </div>
      </fieldset>
      <fieldset class="schedule-days">
        <legend>Horários de funcionamento e folgas</legend>
        <p class="settings-helper">Deixe ambos os horários vazios quando a loja estiver fechada.</p>
        ${days.map(dayFields).join('')}
      </fieldset>
    </fieldset>
    <div class="settings-actions"><button class="button primary" type="submit">Salvar modelo</button><button class="button secondary" type="button" data-cancel-schedule-model>Cancelar</button></div>`;
  const fields = form.querySelector('.schedule-inputs');
  const submit = form.querySelector('[type=submit]');
  const cancel = form.querySelector('[data-cancel-schedule-model]');
  const presets = [...form.querySelectorAll('[data-weekly-preset]')];
  const modal = bindFormDialog(form, { host, resource: 'staff', cancelSelector: '[data-cancel-schedule-model]', wide: true });
  let editing;
  let viewedActive;

  function syncPresets() {
    for (const button of presets) {
      const selected = form.elements.hours.valueAsNumber === Number(button.dataset.weeklyPreset)
        && form.elements.minutes.valueAsNumber === 0;
      button.setAttribute('aria-pressed', String(selected));
    }
  }

  function open(model, activeModel) {
    form.reset();
    editing = model;
    viewedActive = activeModel;
    form.querySelector('h3').textContent = model ? 'Editar modelo de escala' : 'Novo modelo de escala';
    const values = model ?? defaultModel;
    form.elements.name.value = model?.name ?? '';
    form.elements.active.checked = values.active;
    form.elements.workingDays.value = String(values.workingDays ?? 6);
    form.elements.hours.value = Math.floor(values.weeklyMinutes / 60);
    form.elements.minutes.value = values.weeklyMinutes % 60;
    syncPresets();
    const blocked = new Set(values.noOffDays);
    for (const [day] of days) {
      form.elements[`open-${day}`].value = values.openingHours[day]?.open ?? '';
      form.elements[`close-${day}`].value = values.openingHours[day]?.close ?? '';
    }
    for (const input of form.querySelectorAll('input[name=noOffDays]')) input.checked = blocked.has(Number(input.value));
    modal.open();
  }

  function close() {
    editing = viewedActive = undefined;
    form.reset();
    modal.close();
    onClose();
  }

  form.elements.hours.oninput = form.elements.minutes.oninput = syncPresets;
  for (const button of presets) {
    button.onclick = () => {
      form.elements.hours.value = button.dataset.weeklyPreset;
      form.elements.minutes.value = '0';
      syncPresets();
    };
  }
  cancel.onclick = () => { if (!submit.disabled) close(); };
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (!current() || submit.disabled) return;
    const values = new FormData(form);
    const active = values.has('active');
    const openingHours = Object.fromEntries(days.map(([day]) => [day, {
      open: values.get(`open-${day}`) || null,
      close: values.get(`close-${day}`) || null,
    }]));
    const record = {
      id: editing?.id ?? null,
      name: values.get('name').trim(),
      active,
      workingDays: Number(values.get('workingDays')),
      weeklyMinutes: Number(values.get('hours')) * 60 + Number(values.get('minutes')),
      openingHours,
      noOffDays: values.getAll('noOffDays').map(Number),
    };
    if (active && !editing?.active) {
      record.activeModelId = viewedActive?.id ?? null;
      record.activeModelVersion = viewedActive?._version ?? null;
    }
    submit.disabled = cancel.disabled = fields.disabled = true;
    modal.error('');
    try {
      await saveStaff('model', record, editing?._version ?? null);
      if (!current()) return;
      close();
      await onSave();
    } catch (error) {
      if (current()) modal.error(staffError(error));
    } finally {
      submit.disabled = cancel.disabled = fields.disabled = false;
    }
  };

  return {
    open,
    isOpen: () => modal.dialog.open,
    update(staff) {
      if (!modal.dialog.open) return;
      if (editing && staff.models.find(({ id }) => id === editing.id)?._version !== editing._version) {
        modal.error('Este modelo mudou em outra sessão. Seus campos foram preservados. Reabra o modelo para editar a versão atual.');
      } else if (viewedActive?.id !== staff.settings?.id || viewedActive?._version !== staff.settings?._version) {
        modal.error('O modelo ativo mudou em outra sessão. Reabra o formulário antes de ativar outro modelo.');
      }
    },
    dispose: modal.dispose,
  };
}
