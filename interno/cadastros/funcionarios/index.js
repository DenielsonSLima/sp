import { getDataContext } from '../../../shared/data/api.js';
import { bindFormDialog } from '../../../shared/form-dialog.js';
import { escapeHtml, heading } from '../../../shared/ui.js';
import { icon } from '../../../shared/icons.js';
import { filterRecords } from '../../../shared/filters.js';
import { employeeSectors, loadEmployees } from './queries.js';
import { employeeService } from './services.js';
import { watchEmployees } from './realtime.js';

export async function render(root) {
  const admin = ['owner', 'admin'].includes(getDataContext()?.company?.role);
  let employees = await loadEmployees();
  if (!root.isConnected) return;
  root.innerHTML = `<div class="page-heading-actions">
    ${heading('CADASTROS', 'Funcionários', 'Cadastre as pessoas que entram na escala da loja.')}
    <button class="button primary new-employee" type="button">${icon('plus')} Novo funcionário</button>
    </div><label class="staff-search">Buscar funcionário<input type="search" placeholder="Nome, função ou setor"></label>
    <p role="status" class="catalog-status"></p><section class="catalog-grid" aria-label="Funcionários cadastrados"></section>
    <form class="catalog-form" hidden>
      <div class="catalog-fields">
        <label>Nome <input name="name" required maxlength="100" autocomplete="off"></label>
        <label>Setor <select name="sector" required><option value="">Selecione</option>
          ${employeeSectors.map((sector) => `<option>${escapeHtml(sector)}</option>`).join('')}</select></label>
        <label>Cargo ou categoria (opcional)<input name="job" maxlength="80" placeholder="Ex.: Operador de caixa"></label>
        ${admin ? `<label>CPF (opcional)<input name="cpf" inputmode="numeric" maxlength="14" autocomplete="off" placeholder="000.000.000-00"></label>
          <label>Data de assinatura da carteira (opcional)<input type="date" name="signedOn"></label>` : ''}
        <label>Situação<select name="active"><option value="true">Ativo</option><option value="false">Inativo</option></select></label>
      </div><button class="button primary" type="submit">Salvar funcionário</button>
    </form>`;
  const form = root.querySelector('form');
  const status = root.querySelector('[role=status]');
  const search = root.querySelector('[type=search]');
  const list = root.querySelector('.catalog-grid');
  const modal = bindFormDialog(form, { host: root, title: 'Funcionário', resource: 'employees' });
  let editing = null;
  let opening = 0;
  const show = async (employee = null) => {
    const ticket = ++opening;
    let details;
    try {
      details = admin && employee ? await employeeService.details(employee.id) : {};
    } catch (error) {
      status.textContent = error.message;
      return;
    }
    if (!root.isConnected || ticket !== opening) return;
    editing = employee;
    form.reset();
    form.elements.name.value = employee?.name ?? '';
    form.elements.sector.value = employee?.sector ?? '';
    form.elements.job.value = employee?.job ?? '';
    if (admin) {
      form.elements.cpf.value = details.cpf ?? '';
      form.elements.signedOn.value = details.signedOn ?? '';
    }
    form.elements.active.value = String(employee?.active ?? true);
    modal.open();
    form.elements.name.focus();
  };
  function draw() {
    const rows = filterRecords(employees, { query: search.value, searchKeys: ['name', 'sector', 'job'] });
    list.innerHTML = rows.length ? rows.map((employee) => `<article class="card catalog-card">
      <div class="catalog-card-body">
        <p>${escapeHtml(employee.sector)} · ${employee.active ? 'Ativo' : 'Inativo'}</p>
        <h3>${escapeHtml(employee.name)}</h3>
        ${employee.job ? `<p>${escapeHtml(employee.job)}</p>` : ''}
        <div class="catalog-card-actions"><button type="button" class="button secondary" data-edit="${escapeHtml(employee.id)}"
          aria-label="Editar ${escapeHtml(employee.name)}">Editar</button></div>
      </div></article>`).join('') : '<p class="card catalog-empty">Nenhum funcionário encontrado.</p>';
  }
  root.querySelector('.new-employee').onclick = () => show();
  search.oninput = draw;
  list.onclick = (event) => {
    const button = event.target.closest('[data-edit]');
    if (button) show(employees.find((employee) => employee.id === button.dataset.edit));
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    const button = form.querySelector('[type=submit]');
    if (button.disabled) return;
    button.disabled = true;
    try {
      const fields = Object.fromEntries(new FormData(form));
      const saved = await employeeService.save({
        ...fields, name: fields.name.trim(), active: fields.active === 'true',
        ...(editing ? { id: editing.id, _version: editing._version } : {}),
      });
      if (!root.isConnected) return;
      employees = [...employees.filter((employee) => employee.id !== saved.id), saved]
        .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
      modal.close();
      draw();
      status.textContent = 'Funcionário salvo.';
    } catch (error) {
      modal.error(error.message);
    } finally {
      button.disabled = false;
    }
  };
  draw();
  const editId = new URLSearchParams(location.hash.split('?')[1] ?? '').get('editar');
  if (editId) {
    const record = employees.find((item) => item.id === editId);
    if (record) await show(record);
    else status.textContent = 'Funcionário não encontrado no cadastro.';
  }
  watchEmployees(root, async () => {
    const next = await loadEmployees();
    if (!root.isConnected) return;
    employees = next;
    draw();
  });
}
