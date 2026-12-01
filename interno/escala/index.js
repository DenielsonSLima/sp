import { heading } from '../../shared/ui.js';
import { bindFormDialog } from '../../shared/form-dialog.js';
import { loadWeek } from './queries.js';
import { watchSchedule } from './realtime.js';
import { scheduleService } from './services.js';
import { addDays, dayLabel, monday, weekdays } from './dates.js';
import { normalizeDays, scheduleAlerts, scheduleGroups } from './view.js';
import { parseTime, ruleFor, timeValue } from './rules.js';
import { renderRuleSettings } from './settings.js';

export async function render(root) {
  if (location.hash.split(/[?]/)[0] === '#escala/configurar') return renderRuleSettings(root);
  let week = monday(), state = await loadWeek(week);
  if (!root.isConnected) return;
  root.innerHTML = `<div class="page-heading-actions">
    ${heading('ADMINISTRAÇÃO', 'Escala', 'A semana aparece pronta para revisar. Clique em um horário para ajustar.')}
    <a class="button secondary" href="#escala/configurar">Configurar escala</a></div>
    <section class="card staff-toolbar">
      <label>Escolha um dia da semana<input type="date" name="week" value="${week}"></label>
      <p class="staff-week"></p>
      <label class="staff-day-picker">Dia para visualizar<select name="day" data-native-select>
        ${weekdays.map((day, i) => `<option value="${i}">${day}</option>`).join('')}
      </select></label>
    </section>
    <p role="status" class="catalog-status staff-status"></p>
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
  let rows, dirty = false, busy = false, version = 0, editing;
  query('[name=day]').onchange = ({ target }) => { groups.dataset.mobileDay = target.value; };

  function draw() {
    date.value = week;
    query('.staff-week').textContent = `De ${dayLabel(week)} a ${dayLabel(addDays(week, 6))}`;
    groups.innerHTML = rows.length
      ? scheduleGroups(rows, week, state.draft.rules)
      : '<p class="card">Cadastre um funcionário ativo em Cadastros → Funcionários para começar.</p>';
    query('.staff-alerts > div').innerHTML = rows.length ? scheduleAlerts(state.draft, week) : '';
    saveButton.hidden = !rows.length;
  }
  function apply(result) {
    state = result;
    rows = result.draft.assignments.map((row) => ({ ...row, days: normalizeDays(row) }));
    dirty = false;
    status.textContent = !result.record && rows.length
      ? 'Sugestão automática • ainda não salva. Confira e ajuste antes de usar.'
      : '';
    draw();
  }
  function setBusy(value) {
    busy = value;
    date.disabled = saveButton.disabled = value;
    groups.inert = value;
  }
  date.onchange = async () => {
    const next = date.value && monday(date.value);
    if (!next || next === week || (dirty && !window.confirm('Mudar a semana sem salvar os ajustes?'))) {
      date.value = week;
      return;
    }
    ++version;
    setBusy(true);
    try {
      const result = await loadWeek(next);
      if (!root.isConnected) return;
      week = next;
      apply(result);
    } catch (error) {
      date.value = week;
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
    if (busy || !rows.length) return;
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
    if (busy || form.closest('dialog')?.open) return;
    const current = version;
    const result = await loadWeek(week);
    if (!root.isConnected || current !== version || busy || form.closest('dialog')?.open) return;
    if (!dirty) apply(result);
    else if (result.record?._version !== state.record?._version || result.draft.rules?._version !== state.draft.rules?._version) {
      status.textContent = 'A escala mudou em outra sessão. Seus ajustes não foram apagados; recarregue antes de salvar.';
    }
  });
}
