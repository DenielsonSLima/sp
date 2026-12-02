import { bindFormDialog } from '../../../shared/form-dialog.js';
import { escapeHtml } from '../../../shared/ui.js';
import { icon } from '../../../shared/icons.js';
import { saveStaff, staffError } from '../../escala/services.js';

export function bindSectors(host, { current, refresh }) {
  host.className = 'card settings-form schedule-sectors';
  host.setAttribute('aria-labelledby', 'schedule-sectors-title');
  host.innerHTML = `<div class="schedule-panel-heading"><h2 id="schedule-sectors-title">Setores</h2>
    <button type="button" class="button secondary" data-add-sector disabled>${icon('plus')} Novo setor</button></div>
    <div data-sector-list></div><p class="schedule-feedback" data-sector-feedback role="status"></p>
    <form class="settings-form" data-sector-form hidden>
      <h3>Novo setor</h3>
      <fieldset class="settings-fields schedule-inputs" aria-label="Dados do setor">
        <label class="full">Nome do setor<input name="name" maxlength="80" required></label>
        <label>Mínimo aos domingos<input name="sundayMinimum" type="number" min="0" max="500" step="1"></label>
        <label>Máximo aos domingos<input name="sundayMaximum" type="number" min="0" max="500" step="1"></label>
        <label class="settings-check full"><input name="checkOpeningCoverage" type="checkbox">Alertar sobre lacunas de cobertura durante o funcionamento</label>
      </fieldset>
      <p class="settings-helper">Informe a quantidade de pessoas. Campos vazios ficam sem limite cadastrado.</p>
      <div class="settings-actions"><button class="button primary" type="submit">Salvar setor</button><button class="button secondary" type="button" data-cancel-sector>Cancelar</button></div>
    </form>`;
  const create = host.querySelector('[data-add-sector]');
  const list = host.querySelector('[data-sector-list]');
  const form = host.querySelector('[data-sector-form]');
  const submit = form.querySelector('[type=submit]');
  const cancel = form.querySelector('[data-cancel-sector]');
  const fieldset = form.querySelector('fieldset');
  const feedback = host.querySelector('[data-sector-feedback]');
  const modal = bindFormDialog(form, { host, resource: 'staff', cancelSelector: '[data-cancel-sector]' });
  let sectors;
  let editing;
  let lastList = '';

  function drawList() {
    if (!sectors || modal.dialog.open) return;
    const html = sectors.length ? `<ul class="schedule-item-list">${sectors.map((sector) => `<li>
      <div><strong>${escapeHtml(sector.name)}</strong>
      <p>Domingo <span>Mín. ${sector.sundayMinimum ?? '—'}</span> <span>Máx. ${sector.sundayMaximum ?? '—'}</span></p>
      ${sector.checkOpeningCoverage ? '<p>Alertas de cobertura ativos</p>' : ''}</div>
      <button type="button" class="button secondary" data-edit-sector="${escapeHtml(sector.id)}" aria-label="Editar setor ${escapeHtml(sector.name)}">Editar</button>
      </li>`).join('')}</ul>` : '<p class="settings-helper">Nenhum setor cadastrado.</p>';
    if (html !== lastList) {
      const focusedId = document.activeElement?.dataset.editSector;
      list.innerHTML = html;
      lastList = html;
      if (focusedId) {
        const replacement = [...list.querySelectorAll('[data-edit-sector]')]
          .find((button) => button.dataset.editSector === focusedId);
        (replacement || create).focus();
      }
    }
  }

  function openSector(sector) {
    form.reset();
    editing = sector;
    form.querySelector('h3').textContent = sector ? 'Editar setor' : 'Novo setor';
    for (const key of ['name', 'sundayMinimum', 'sundayMaximum']) form.elements[key].value = sector?.[key] ?? '';
    form.elements.checkOpeningCoverage.checked = sector?.checkOpeningCoverage === true;
    modal.open();
  }

  function closeSector() {
    const id = editing?.id;
    editing = undefined;
    form.reset();
    modal.close();
    drawList();
    if (!host.contains(document.activeElement)) {
      const replacement = [...list.querySelectorAll('[data-edit-sector]')].find((button) => button.dataset.editSector === id);
      (replacement || create).focus();
    }
  }

  create.onclick = () => openSector();
  cancel.onclick = () => { if (!submit.disabled) closeSector(); };
  list.onclick = (event) => {
    const id = event.target.closest('button[data-edit-sector]')?.dataset.editSector;
    if (!id) return;
    const sector = sectors.find((row) => row.id === id);
    if (sector) openSector(sector);
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (!current() || submit.disabled) return;
    const record = {
      ...(editing ? { id: editing.id } : {}),
      name: form.elements.name.value.trim(),
      sundayMinimum: form.elements.sundayMinimum.value === '' ? null : form.elements.sundayMinimum.valueAsNumber,
      sundayMaximum: form.elements.sundayMaximum.value === '' ? null : form.elements.sundayMaximum.valueAsNumber,
      checkOpeningCoverage: form.elements.checkOpeningCoverage.checked,
    };
    submit.disabled = cancel.disabled = fieldset.disabled = true;
    modal.error('');
    try {
      await saveStaff('sector', record, editing?._version);
      if (!current()) return;
      closeSector();
      feedback.textContent = 'Setor salvo.';
      await refresh();
    } catch (error) {
      if (current()) modal.error(staffError(error));
    } finally {
      submit.disabled = cancel.disabled = fieldset.disabled = false;
    }
  };

  return {
    update(rows) {
      sectors = rows;
      create.disabled = false;
      drawList();
      if (modal.dialog.open && editing && sectors.find(({ id }) => id === editing.id)?._version !== editing._version) {
        modal.error('Este setor mudou em outra sessão. Seus campos foram preservados. Reabra o setor para editar a versão atual.');
      }
    },
    dispose: modal.dispose,
  };
}
