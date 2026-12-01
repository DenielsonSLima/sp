import { getDataContext } from '../../shared/data/api.js';
import { employeeSectors } from '../cadastros/funcionarios/queries.js';
import { heading, escapeHtml } from '../../shared/ui.js';
import { bindFormDialog } from '../../shared/form-dialog.js';
import { loadWeek } from './queries.js';
import { watchSchedule } from './realtime.js';
import { scheduleService } from './services.js';
import { addDays, dayLabel, monday, today, weekdays } from './dates.js';
import { normalizeDays, scheduleAlerts, scheduleGroups } from './view.js';
import { parseTime, ruleFor, timeValue } from './rules.js';
import { renderRuleSettings } from './settings.js';
import { bindWeekRoster } from './roster.js';
import { bindScheduleExport } from './export-actions.js';

export async function render(root) {
  if (location.hash.split(/[?]/)[0] === '#escala/configurar') return renderRuleSettings(root);
  let reference = today(), week = monday(reference), state = await loadWeek(week);
  const canEditRegistry = getDataContext()?.company?.modules?.includes('cadastros');
  if (!root.isConnected) return;
  root.innerHTML = `<div class="page-heading-actions">
    ${heading('ADMINISTRAÇÃO', 'Escala', 'A semana aparece pronta para revisar. Clique em um horário para ajustar.')}
    <a class="button secondary" href="#escala/configurar">Configurar escala</a></div>
    <section class="card staff-toolbar">
      <label>Escolha um dia da semana<input type="date" name="week" value="${reference}"></label>
      <p class="staff-week"></p>
      <label class="staff-day-picker">Dia para visualizar<select name="day" data-native-select>
        ${weekdays.map((day, i) => `<option value="${i}">${day}</option>`).join('')}
      </select></label>
    </section>
    <div class="staff-controls">
      <div class="module-tabs" role="group" aria-label="Visualização da escala">
        <button type="button" data-view="general" aria-pressed="true">Geral</button>
        <button type="button" data-view="sector" aria-pressed="false">Por setor</button>
      </div>
      <label class="staff-view-sector" hidden>Setor <select name="view-sector" data-native-select>
        ${employeeSectors.map((item) => `<option>${escapeHtml(item)}</option>`).join('')}
      </select></label>
      <div class="staff-export"><label>Período do PDF<select name="pdf-period" data-native-select>
        <option value="weekly">Semanal</option><option value="fortnight">Quinzenal</option><option value="monthly">Mensal</option>
      </select></label><button class="button secondary staff-export-button" type="button">Exportar PDF</button></div>
    </div>
    <p role="status" class="catalog-status staff-status"></p>
    <section class="staff-roster"><details class="card"><summary>Gerenciar equipe da semana</summary>
      <p>Inclua ou retire pessoas nesta escala. Isso não ativa nem desativa o cadastro.</p>
      <div class="staff-roster-controls"><label>Funcionário para incluir<select name="candidate" data-native-select></select></label>
      <button type="button" class="button secondary" data-include disabled>Incluir na semana</button></div>
      <p role="status" aria-live="polite"></p><div class="staff-members"></div></details></section>
    <div class="staff-groups" data-mobile-day="0"></div>
    <button type="button" class="button primary staff-save">Salvar e conferir horários</button>
    <section class="card staff-alerts" aria-label="Cobertura da escala"><h2>Conferência da semana</h2><div></div></section>
    <form class="catalog-form" hidden>
      <p class="staff-edit-person"></p>
      <label><input type="checkbox" name="dayOff"> Folga</label>
      <fieldset class="staff-rule-fields"><div class="staff-rule-grid">
        <label>Entrada<input required type="time" name="start"></label>
        <label>Saída<input required type="time" name="end"></label>
        <label>Início da pausa<input type="time" name="breakStart"></label>
        <label>Fim da pausa<input type="time" name="breakEnd"></label>
      </div></fieldset>
      <button class="button primary" type="submit">Aplicar ajuste</button>
    </form>`;
  const query = (selector) => root.querySelector(selector);
  const date = query('[name=week]'), status = query('[role=status]'), saveButton = query('.staff-save');
  const groups = query('.staff-groups'), form = query('form');
  const modal = bindFormDialog(form, { host: root, title: 'Ajustar dia' });
  let rows, dirty = false, busy = false, version = 0, editing, currentView = 'general';
  const sectorPicker = query('[name=view-sector]');
  const currentSector = () => currentView === 'sector' ? sectorPicker.value : '';
  const markEdited = () => {
    dirty = true;
    draw();
    status.textContent = 'Ajustes não salvos. Salve para recalcular a conferência de horários.';
  };
  const roster = bindWeekRoster(query('.staff-roster'), {
    getWeek: () => week, getRows: () => rows, markEdited,
    editEmployee: (id) => {
      if (!canEditRegistry) {
        query('.staff-roster [role=status]').textContent = 'Para editar o cadastro, seu perfil também precisa de acesso a Cadastros.';
        return;
      }
      if (dirty && !window.confirm('Ir ao cadastro sem salvar os ajustes desta semana?')) return;
      location.hash = `#cadastros/funcionarios?editar=${encodeURIComponent(id)}`;
    },
  });
  bindScheduleExport(root, { getReference: () => reference, getSector: currentSector, isDirty: () => dirty });
  for (const button of root.querySelectorAll('[data-view]')) button.onclick = () => {
    currentView = button.dataset.view;
    for (const tab of root.querySelectorAll('[data-view]')) tab.setAttribute('aria-pressed', String(tab === button));
    query('.staff-view-sector').hidden = currentView !== 'sector';
    if (currentView === 'sector' && !rows.some(({ sector }) => sector === sectorPicker.value) && rows[0]) sectorPicker.value = rows[0].sector;
    draw();
  };
  sectorPicker.onchange = draw;
  query('[name=day]').onchange = ({ target }) => { groups.dataset.mobileDay = target.value; };

  function draw() {
    date.value = reference;
    query('.staff-week').textContent = `De ${dayLabel(week)} a ${dayLabel(addDays(week, 6))}`;
    groups.innerHTML = rows.length
      ? scheduleGroups(rows, week, state.draft.rules, currentSector())
      : '<p class="card">Nenhum funcionário nesta escala. Use Gerenciar equipe da semana ou Cadastros → Funcionários.</p>';
    query('.staff-alerts > div').innerHTML = rows.length || state.draft.alerts?.length
      ? scheduleAlerts(state.draft, week, currentSector()) : '';
    saveButton.hidden = !rows.length && !dirty;
    if (roster.isOpen()) roster.draw();
  }
  function apply(result) {
    state = result;
    rows = result.draft.assignments.map((row) => ({ ...row, days: normalizeDays(row) }));
    dirty = false;
    roster.reset();
    status.textContent = !result.record && rows.length
      ? 'Sugestão automática • ainda não salva. Confira e ajuste antes de usar.'
      : '';
    draw();
  }
  function setBusy(value) {
    busy = value;
    date.disabled = saveButton.disabled = value;
    groups.inert = query('.staff-roster').inert = value;
  }
  date.onchange = async () => {
    const chosen = date.value, next = chosen && monday(chosen);
    if (next === week) { reference = chosen; return; }
    if (!next || (dirty && !window.confirm('Mudar a semana sem salvar os ajustes?'))) {
      date.value = reference;
      return;
    }
    ++version;
    setBusy(true);
    try {
      const result = await loadWeek(next);
      if (!root.isConnected) return;
      week = next;
      reference = chosen;
      apply(result);
    } catch (error) {
      date.value = reference;
      status.textContent = error.message;
    } finally { setBusy(false); }
  };
  groups.onclick = (event) => {
    const target = event.target.closest('[data-worker]');
    if (!target) return;
    const row = rows.find((item) => item.employeeId === target.dataset.worker);
    if (!row) return;
    const day = Number(target.dataset.day);
    const shift = row.days[day];
    const rule = ruleFor(state.draft.rules, row.sector);
    editing = { row, day, rule };
    query('.staff-edit-person').textContent = `${row.name} · ${weekdays[day]}, ${dayLabel(addDays(week, day))}`;
    form.elements.dayOff.disabled = rule.blockedDays.includes(day);
    form.elements.dayOff.checked = !shift && !form.elements.dayOff.disabled;
    for (const field of ['start', 'end', 'breakStart', 'breakEnd']) form.elements[field].value = timeValue(shift?.[field]);
    form.querySelector('fieldset').disabled = form.elements.dayOff.checked;
    modal.open();
  };
  form.elements.dayOff.onchange = () => { form.querySelector('fieldset').disabled = form.elements.dayOff.checked; };
  form.onsubmit = (event) => {
    event.preventDefault();
    const { row, day, rule } = editing;
    const shift = form.elements.dayOff.checked ? null
      : Object.fromEntries(['start','end','breakStart','breakEnd'].map((name) => [name, parseTime(form.elements[name].value)]));
    if (shift) {
      const open = day === 6 ? rule.sundayOpen : rule.weekdayOpen;
      const close = day === 6 ? rule.sundayClose : rule.weekdayClose;
      if (shift.start < open || shift.end > close || shift.end <= shift.start) {
        modal.error('O turno deve caber no horário de funcionamento do setor.');
        return;
      }
      if ((shift.breakStart === null) !== (shift.breakEnd === null)
        || (shift.breakStart !== null && !(shift.start < shift.breakStart && shift.breakStart < shift.breakEnd && shift.breakEnd < shift.end))) {
        modal.error('Informe os dois horários da pausa, dentro do turno, ou deixe ambos em branco.');
        return;
      }
    }
    row.days[day] = shift;
    row.minutes = row.days.reduce((sum, shift) => sum + (shift ? shift.end - shift.start - (shift.breakEnd - shift.breakStart) : 0), 0);
    dirty = true;
    modal.close();
    draw();
    groups.querySelector(`[data-worker="${CSS.escape(row.employeeId)}"][data-day="${day}"]`)?.focus();
    status.textContent = 'Ajustes não salvos. Salve para recalcular a conferência de horários.';
  };
  saveButton.onclick = async () => {
    if (busy || (!rows.length && !dirty)) return;
    ++version;
    setBusy(true);
    try {
      const record = await scheduleService.save({
        id: week, _version: state.record?._version, rulesVersion: state.draft.rules?._version ?? null,
        assignments: rows.map(({ employeeId, days }) => ({ employeeId, days })),
      });
      if (!root.isConnected) return;
      apply({ ...state, record, draft: record });
      status.textContent = 'Escala salva. Confira os avisos abaixo.';
    } catch (error) {
      status.textContent = error.message;
    } finally { setBusy(false); }
  };
  apply(state);
  watchSchedule(root, async () => {
    if (busy || roster.isOpen() || form.closest('dialog')?.open) return;
    const current = version;
    const result = await loadWeek(week);
    if (!root.isConnected || current !== version || busy || roster.isOpen() || form.closest('dialog')?.open) return;
    if (!dirty) apply(result);
    else if (result.record?._version !== state.record?._version || result.draft.rules?._version !== state.draft.rules?._version) {
      status.textContent = 'A escala mudou em outra sessão. Seus ajustes não foram apagados; recarregue antes de salvar.';
    }
  });
}
