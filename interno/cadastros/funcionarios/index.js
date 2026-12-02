import { bindFormDialog } from '../../../shared/form-dialog.js';
import { escapeHtml, heading } from '../../../shared/ui.js';
import { icon } from '../../../shared/icons.js';
import { filterRecords } from '../../../shared/filters.js';
import { getDataContext } from '../../../shared/data/api.js';
import { loadStaff } from '../../escala/queries.js';
import { watchStaff } from '../../escala/realtime.js';
import { saveStaff, staffError } from '../../escala/services.js';

const sundayRules = {
  any: 'Disponível conforme a escala',
  always: 'Trabalha todos os domingos',
  never: 'Folga todos os domingos',
  alternate: 'Alterna entre trabalho e folga',
};

function employeeForm() {
  const sundayOptions = Object.entries(sundayRules)
    .map(([id, label]) => `<option value="${id}">${label}</option>`)
    .join('');
  return `<form class="card catalog-form" data-employee-form hidden>
    <h3>Novo funcionário</h3>
    <fieldset class="catalog-fields staff-form-fields" aria-label="Dados do funcionário">
      <label class="full">Nome completo<input name="name" maxlength="120" required autocomplete="off"></label>
      <label>Categoria<input name="category" maxlength="80" autocomplete="off"></label>
      <label>Setor<select name="sectorId"></select></label>
      <label>CPF (opcional)<input name="cpf" inputmode="numeric" maxlength="14" placeholder="000.000.000-00" autocomplete="off"></label>
      <label>Data de admissão (opcional)<input name="employmentDate" type="date"></label>
      <label>Domingos<select name="sundayRule">${sundayOptions}</select></label>
      <label>Situação<select name="active"><option value="true">Ativo</option><option value="false">Inativo</option></select></label>
      <label class="full" data-sunday-anchor hidden>Um domingo em que trabalha
        <input name="sundayAnchor" type="date" aria-describedby="employee-sunday-anchor-help" disabled>
        <span class="catalog-helper" id="employee-sunday-anchor-help">A alternância começa com trabalho nesse domingo.</span>
      </label>
    </fieldset>
    <div class="catalog-form-actions"><button class="button primary" type="submit">Salvar</button><button class="button secondary" type="button" data-cancel-employee>Cancelar</button></div>
  </form>`;
}

export async function render(root) {
  const route = location.hash;
  const initialContext = getDataContext();
  const current = () => {
    const context = getDataContext();
    return root.isConnected && !root.inert && route === location.hash
      && ['owner', 'admin'].includes(context?.company?.role)
      && context?.companyId === initialContext?.companyId && context?.user?.id === initialContext?.user?.id;
  };
  root.innerHTML = `<div class="page-heading-actions">${heading('CADASTROS', 'Funcionários')}
    <button type="button" class="button primary" data-new-employee disabled>${icon('plus')} Novo funcionário</button></div>
    <div class="card staff-filters">
      <label>Buscar funcionário<input type="search" data-employee-search placeholder="Nome, categoria ou setor"></label>
      <label>Situação<select data-employee-status><option value="all">Todos</option><option value="true">Ativos</option><option value="false">Inativos</option></select></label>
    </div>
    <p class="catalog-count" data-employee-count aria-live="polite"></p>
    <section data-employee-list aria-label="Funcionários cadastrados"><p role="status">Carregando funcionários…</p></section>
    <p class="catalog-status" data-employee-feedback role="status"></p>${employeeForm()}`;

  const form = root.querySelector('[data-employee-form]');
  const fieldset = form.querySelector('fieldset');
  const list = root.querySelector('[data-employee-list]');
  const search = root.querySelector('[data-employee-search]');
  const status = root.querySelector('[data-employee-status]');
  const create = root.querySelector('[data-new-employee]');
  const feedback = root.querySelector('[data-employee-feedback]');
  const submit = form.querySelector('[type=submit]');
  const cancel = form.querySelector('[data-cancel-employee]');
  const modal = bindFormDialog(form, { host: root, resource: 'staff', cancelSelector: '[data-cancel-employee]' });
  let staff;
  let editing;
  let revision = 0;
  let lastList = '';

  function drawList() {
    if (!staff || modal.dialog.open) return;
    const sectorNames = new Map(staff.sectors.map(({ id, name }) => [id, name]));
    const rows = staff.employees.map((employee) => ({ ...employee, sectorName: sectorNames.get(employee.sectorId) || '' }));
    const visible = filterRecords(rows, { query: search.value, searchKeys: ['name', 'category', 'sectorName'] })
      .filter(({ active }) => status.value === 'all' || String(active) === status.value);
    root.querySelector('[data-employee-count]').textContent = `${visible.length} ${visible.length === 1 ? 'funcionário' : 'funcionários'}`;
    const html = visible.length ? `<div class="card staff-table-wrap" role="region" aria-label="Lista de funcionários" tabindex="0"><table class="staff-table">
      <thead><tr><th scope="col">Nome</th><th scope="col">Categoria</th><th scope="col">Setor</th><th scope="col">Domingos</th><th scope="col">Situação</th><th scope="col"><span class="visually-hidden">Ações</span></th></tr></thead>
      <tbody>${visible.map(employeeRow).join('')}</tbody></table></div>`
      : `<div class="card catalog-empty"><h3>${rows.length ? 'Nenhum funcionário encontrado' : 'Nenhum funcionário cadastrado'}</h3></div>`;
    if (html !== lastList) {
      const focusedId = document.activeElement?.dataset.editEmployee;
      list.innerHTML = html;
      lastList = html;
      if (focusedId) {
        const replacement = [...list.querySelectorAll('[data-edit-employee]')]
          .find((button) => button.dataset.editEmployee === focusedId);
        (replacement || create).focus();
      }
    }
  }

  function syncSundayAnchor() {
    const enabled = form.elements.sundayRule.value === 'alternate';
    form.querySelector('[data-sunday-anchor]').hidden = !enabled;
    form.elements.sundayAnchor.disabled = !enabled;
    form.elements.sundayAnchor.required = enabled;
  }

  function openEmployee(employee) {
    form.reset();
    editing = employee;
    form.querySelector('h3').textContent = employee ? 'Editar funcionário' : 'Novo funcionário';
    form.elements.sectorId.replaceChildren(new Option('Sem setor', ''), ...staff.sectors.map(({ id, name }) => new Option(name, id)));
    for (const key of ['name', 'category', 'sectorId', 'cpf', 'employmentDate', 'sundayAnchor']) {
      form.elements[key].value = employee?.[key] ?? '';
    }
    form.elements.sundayRule.value = employee?.sundayRule ?? 'any';
    form.elements.active.value = String(employee?.active ?? true);
    syncSundayAnchor();
    modal.open();
  }

  function closeEmployee() {
    const id = editing?.id;
    editing = undefined;
    form.reset();
    modal.close();
    drawList();
    if (!root.contains(document.activeElement)) {
      const replacement = [...list.querySelectorAll('[data-edit-employee]')].find((button) => button.dataset.editEmployee === id);
      (replacement || create).focus();
    }
  }

  async function refresh() {
    const request = ++revision;
    try {
      const next = await loadStaff();
      if (!current() || request !== revision) return;
      staff = next;
      create.disabled = false;
      drawList();
      if (modal.dialog.open && editing && staff.employees.find(({ id }) => id === editing.id)?._version !== editing._version) {
        modal.error('Este cadastro mudou em outra sessão. Seus campos foram preservados. Reabra o cadastro para editar a versão atual.');
      }
    } catch (error) {
      if (!current() || request !== revision) return;
      if (!staff) list.replaceChildren();
      feedback.textContent = staffError(error);
    }
  }

  create.onclick = () => openEmployee();
  search.oninput = status.onchange = drawList;
  form.elements.sundayRule.onchange = syncSundayAnchor;
  cancel.onclick = () => { if (!submit.disabled) closeEmployee(); };
  list.onclick = (event) => {
    const id = event.target.closest('button[data-edit-employee]')?.dataset.editEmployee;
    if (!id || !staff) return;
    const employee = staff.employees.find((row) => row.id === id);
    if (employee) openEmployee(employee);
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (submit.disabled || !current()) return;
    const fields = new FormData(form);
    const record = {
      ...(editing ? { id: editing.id } : {}),
      name: fields.get('name').trim(),
      category: fields.get('category').trim(),
      sectorId: fields.get('sectorId') || null,
      cpf: fields.get('cpf').trim() || null,
      employmentDate: fields.get('employmentDate') || null,
      sundayRule: fields.get('sundayRule'),
      sundayAnchor: fields.get('sundayAnchor') || null,
      active: fields.get('active') === 'true',
    };
    submit.disabled = cancel.disabled = true;
    fieldset.disabled = true;
    modal.error('');
    try {
      await saveStaff('employee', record, editing?._version);
      if (!current()) return;
      closeEmployee();
      feedback.textContent = 'Funcionário salvo.';
      await refresh();
    } catch (error) {
      if (current()) modal.error(staffError(error));
    } finally {
      submit.disabled = cancel.disabled = false;
      fieldset.disabled = false;
    }
  };

  const stop = watchStaff(() => void refresh());
  const observer = new MutationObserver(() => { if (!root.isConnected) dispose(); });
  function dispose() {
    stop();
    observer.disconnect();
    window.removeEventListener('hashchange', dispose);
  }
  window.addEventListener('hashchange', dispose);
  observer.observe(document.body, { childList: true, subtree: true });
  await refresh();
}

function employeeRow({ id, name, category, sectorName, sundayRule, active }) {
  return `<tr>
    <th scope="row">${escapeHtml(name)}</th><td>${escapeHtml(category || '—')}</td><td>${escapeHtml(sectorName || '—')}</td>
    <td>${escapeHtml(sundayRules[sundayRule] || sundayRules.any)}</td>
    <td><span class="staff-state${active ? ' staff-state-active' : ''}">${active ? 'Ativo' : 'Inativo'}</span></td>
    <td><button type="button" class="button secondary" data-edit-employee="${escapeHtml(id)}" aria-label="Editar ${escapeHtml(name)}">Editar</button></td></tr>`;
}
