import { escapeHtml } from '../../shared/ui.js';
import { scheduleService } from './services.js';
import { normalizeDays } from './view.js';

export function bindWeekRoster(host, { getWeek, getRows, markEdited, editEmployee }) {
  const details = host.querySelector('details');
  const listing = host.querySelector('.staff-members');
  const picker = host.querySelector('[name=candidate]');
  const add = host.querySelector('[data-include]');
  const status = host.querySelector('[role=status]');
  let candidates = [], ticket = 0, loadedWeek = null, busy = false;
  let restored = new Map();

  function draw() {
    const rows = getRows();
    listing.innerHTML = rows.length ? rows.slice().sort((a,b) => a.name.localeCompare(b.name,'pt-BR')).map((row) =>
      `<div class="staff-member"><strong>${escapeHtml(row.name)}</strong><small>${escapeHtml(row.sector)}</small>
      <span><button class="button secondary" type="button" data-edit-employee="${escapeHtml(row.employeeId)}">Editar cadastro</button>
      <button class="button secondary" type="button" data-remove="${escapeHtml(row.employeeId)}">Tirar desta semana</button></span></div>`).join('')
      : '<p>Nenhum funcionário nesta semana.</p>';
    const ids = new Set(rows.map(({ employeeId }) => employeeId));
    const available = candidates.filter((entry) => !ids.has(entry.employeeId));
    picker.innerHTML = available.length
      ? '<option value="">Escolha um funcionário</option>' + available.map((entry) =>
        `<option value="${escapeHtml(entry.employeeId)}">${escapeHtml(entry.name)} · ${escapeHtml(entry.sector)}</option>`).join('')
      : '<option value="">Nenhum outro funcionário ativo</option>';
    add.disabled = true;
    picker.disabled = busy || !available.length;
  }
  async function load() {
    const week = getWeek();
    const current = ++ticket;
    busy = true;
    status.textContent = 'Buscando funcionários ativos…';
    draw();
    try {
      const { assignments } = await scheduleService.preview(week);
      if (!host.isConnected || current !== ticket || week !== getWeek()) return;
      candidates = assignments;
      loadedWeek = week;
      status.textContent = '';
    } catch (error) {
      if (current === ticket) status.textContent = error.message;
    } finally {
      if (current === ticket) { busy = false; draw(); }
    }
  }
  details.ontoggle = () => { if (details.open) void load(); };
  listing.onclick = (event) => {
    const edit = event.target.closest('[data-edit-employee]');
    if (edit) return editEmployee(edit.dataset.editEmployee);
    const remove = event.target.closest('[data-remove]');
    if (!remove) return;
    const rows = getRows();
    const index = rows.findIndex(({ employeeId }) => employeeId === remove.dataset.remove);
    if (index < 0) return;
    const [person] = rows.splice(index, 1);
    restored.set(person.employeeId, person);
    if (!candidates.some(({ employeeId }) => employeeId === person.employeeId)) candidates.push(person);
    status.textContent = 'Retirado só desta semana. O cadastro continua ativo.';
    markEdited();
    draw();
    picker.focus();
  };
  picker.onchange = () => { add.disabled = busy || !picker.value; };
  add.onclick = () => {
    if (busy || loadedWeek !== getWeek()) return;
    const entry = candidates.find(({ employeeId }) => employeeId === picker.value);
    if (!entry || getRows().some(({ employeeId }) => employeeId === entry.employeeId)) return;
    const person = restored.get(entry.employeeId) ?? entry;
    getRows().push({ ...person, days: normalizeDays(person) });
    status.textContent = 'Funcionário incluído. Confira os horários e salve a semana.';
    markEdited();
    draw();
  };
  return {
    reset() {
      ++ticket;
      candidates = [];
      restored = new Map();
      busy = false;
      loadedWeek = null;
      details.open = false;
      status.textContent = '';
      draw();
    },
    isOpen: () => details.open,
    draw,
  };
}
