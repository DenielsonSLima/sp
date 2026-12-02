import { escapeHtml, heading } from '../../../shared/ui.js';
import { icon } from '../../../shared/icons.js';
import { getDataContext } from '../../../shared/data/api.js';
import { loadStaff } from '../../escala/queries.js';
import { watchStaff } from '../../escala/realtime.js';
import { staffError } from '../../escala/services.js';
import { bindModelForm } from './model-form.js';
import { bindSectors } from './sectors.js';

export async function render(root) {
  const route = location.hash;
  const initialContext = getDataContext();
  const current = () => {
    const context = getDataContext();
    return root.isConnected && !root.inert && route === location.hash
      && ['owner', 'admin'].includes(context?.company?.role)
      && context?.companyId === initialContext?.companyId && context?.user?.id === initialContext?.user?.id;
  };
  root.innerHTML = `<div class="page-heading-actions">${heading('CADASTROS', 'Modelos de escala')}
    <button type="button" class="button primary" data-new-schedule-model disabled>${icon('plus')} Novo modelo</button></div>
    <div class="schedule-setup">
      <section class="card settings-form schedule-models" aria-labelledby="schedule-model-list-title">
        <div class="schedule-panel-heading"><h2 id="schedule-model-list-title">Modelos cadastrados</h2></div>
        <div data-schedule-model-list><p role="status">Carregando modelos…</p></div>
        <p class="schedule-feedback" data-schedule-model-status role="status"></p>
      </section>
      <section data-sectors></section>
    </div>`;

  const create = root.querySelector('[data-new-schedule-model]');
  const list = root.querySelector('[data-schedule-model-list]');
  const feedback = root.querySelector('[data-schedule-model-status]');
  const modelForm = bindModelForm(root, { current, onClose: drawModels, onSave: async () => {
    feedback.textContent = 'Modelo de escala salvo.';
    await refresh();
  } });
  const sectors = bindSectors(root.querySelector('[data-sectors]'), { current, refresh });
  let staff;
  let revision = 0;
  let lastList = '';

  function drawModels() {
    if (!staff || modelForm.isOpen()) return;
    const html = staff.models.length ? `<ul class="schedule-item-list">${staff.models.map(modelRow).join('')}</ul>`
      : '<p class="settings-helper">Nenhum modelo de escala cadastrado.</p>';
    if (html !== lastList) {
      const focusedId = document.activeElement?.dataset.editScheduleModel;
      list.innerHTML = html;
      lastList = html;
      if (focusedId) {
        const replacement = [...list.querySelectorAll('[data-edit-schedule-model]')]
          .find((button) => button.dataset.editScheduleModel === focusedId);
        (replacement || create).focus();
      }
    }
  }

  async function refresh() {
    const request = ++revision;
    try {
      const next = await loadStaff();
      if (!current() || request !== revision) return;
      staff = next;
      create.disabled = false;
      drawModels();
      modelForm.update(staff);
      sectors.update(staff.sectors);
    } catch (error) {
      if (!current() || request !== revision) return;
      if (!staff) list.replaceChildren();
      feedback.textContent = staffError(error);
    }
  }

  create.onclick = () => modelForm.open(null, staff.settings);
  list.onclick = (event) => {
    const id = event.target.closest('button[data-edit-schedule-model]')?.dataset.editScheduleModel;
    if (!id) return;
    const model = staff.models.find((row) => row.id === id);
    if (model) modelForm.open(model, staff.settings);
  };
  const stop = watchStaff(() => void refresh());
  const observer = new MutationObserver(() => { if (!root.isConnected) dispose(); });
  function dispose() {
    stop();
    sectors.dispose();
    modelForm.dispose();
    observer.disconnect();
    window.removeEventListener('hashchange', dispose);
  }
  window.addEventListener('hashchange', dispose);
  observer.observe(document.body, { childList: true, subtree: true });
  await refresh();
}

function modelRow(model) {
  const hours = Math.floor(model.weeklyMinutes / 60);
  const minutes = model.weeklyMinutes % 60;
  const workingDays = model.workingDays ?? 6;
  return `<li>
    <div><strong>${escapeHtml(model.name)}</strong><p>${hours}h${minutes ? ` ${minutes}min` : ''} semanais · ${workingDays}×${7 - workingDays}</p></div>
    <span class="schedule-model-state${model.active ? ' is-active' : ''}">${model.active ? 'Ativo' : 'Inativo'}</span>
    <button type="button" class="button secondary" data-edit-schedule-model="${escapeHtml(model.id)}" aria-label="Editar modelo ${escapeHtml(model.name)}">Editar</button>
  </li>`;
}
