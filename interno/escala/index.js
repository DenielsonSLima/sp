import { heading } from '../../shared/ui.js';
import { loadWeek } from './queries.js';
import { watchSchedule } from './realtime.js';
import { scheduleService } from './services.js';
import { addDays, dayLabel, monday, weekdays } from './dates.js';
import { scheduleAlerts, scheduleGroups } from './view.js';

const newRow = ({ id, name, sector }) => ({ employeeId: id, name, sector, days: Array(7).fill('unset') });

export async function render(root) {
  let week = monday(), record, employees, rows, minimums, dirty = false, busy = false, generation = 0;
  [employees, record] = await loadWeek(week);
  if (!root.isConnected) return;
  root.innerHTML = `${heading('ADMINISTRAÇÃO', 'Escala', 'Monte a semana por setor. Os horários aparecem por extenso, e o sistema avisa quando falta alguém.')}
    <section class="card staff-toolbar">
      <label>Escolha um dia da semana<input type="date" name="week" value="${week}"></label>
      <p class="staff-week"></p>
      <label class="staff-day-picker">Dia para visualizar<select name="day" data-native-select>
        ${weekdays.map((day, i) => `<option value="${i}">${day}</option>`).join('')}
      </select></label>
      <button type="button" class="button secondary staff-generate">Gerar rascunho 5×2</button>
      <button type="button" class="button secondary staff-sync">Incluir novos funcionários</button>
    </section>
    <p class="staff-note">Neste modelo, a loja funciona das 7h às 19h, todos os dias. Pausas:
      11h30–12h30 no turno das 7h, 13h–14h no das 9h e 14h–15h no das 11h.</p>
    <p role="status" class="catalog-status staff-status"></p>
    <form class="staff-form">
      <fieldset><div class="staff-groups" data-mobile-day="0"></div>
      <button type="submit" class="button primary staff-save">Salvar e conferir horários</button></fieldset>
    </form>
    <section class="card staff-alerts" aria-label="Cobertura da escala"><h2>Onde falta gente?</h2><div></div></section>`;
  const query = (selector) => root.querySelector(selector);
  const date = query('[name=week]');
  query('[name=day]').onchange = (event) => {
    query('.staff-groups').dataset.mobileDay = event.target.value;
  };
  const status = query('[role=status]');
  const form = query('form');
  const genButton = query('.staff-generate');
  const syncButton = query('.staff-sync');
  const active = () => employees.filter((person) => person.active);
  const missing = () => active().filter((person) => !rows.some((row) => row.employeeId === person.id));
  const reviewControls = () => {
    date.disabled = busy;
    form.querySelector('fieldset').disabled = busy;
    genButton.hidden = Boolean(record);
    genButton.disabled = busy || !active().length || dirty;
    syncButton.hidden = !record || !missing().length;
    syncButton.disabled = busy;
    query('.staff-save').hidden = !rows.length;
  };
  const draw = () => {
    date.value = week;
    query('.staff-week').textContent = `De ${dayLabel(week)} a ${dayLabel(addDays(week, 6))}`;
    query('.staff-groups').innerHTML = rows.length
      ? scheduleGroups(rows, week, minimums)
      : '<p class="card">Cadastre um funcionário ativo em Cadastros → Funcionários para começar.</p>';
    query('.staff-alerts > div').innerHTML = scheduleAlerts(record, week);
    reviewControls();
  };
  function apply(items, saved) {
    employees = items;
    record = saved;
    rows = saved ? structuredClone(saved.assignments) : active().map(newRow);
    minimums = { ...saved?.minimums };
    dirty = false;
    draw();
  }
  async function navigate(weekToLoad) {
    const current = ++generation;
    const result = await loadWeek(weekToLoad);
    if (!root.isConnected || current !== generation) return;
    week = weekToLoad;
    apply(...result);
  }
  date.onchange = async () => {
    const next = date.value && monday(date.value);
    if (!next || next === week || (dirty && !window.confirm('Mudar a semana sem salvar os ajustes?'))) {
      date.value = week;
      return;
    }
    busy = true;
    status.textContent = 'Carregando a semana…';
    reviewControls();
    try {
      await navigate(next);
      status.textContent = '';
    } catch (error) {
      date.value = week;
      status.textContent = error.message;
    } finally {
      busy = false;
      reviewControls();
    }
  };
  function markDirty() {
    dirty = true;
    status.textContent = 'Ajustes não salvos. Salve para atualizar a conferência de horários.';
    reviewControls();
  }
  form.addEventListener('input', ({ target }) => {
    if (target.matches('[data-worker]')) {
      const row = rows.find((entry) => entry.employeeId === target.dataset.worker);
      if (!row) return;
      row.days[Number(target.dataset.day)] = target.value;
      markDirty();
    }
    if (target.matches('[data-sector]')) {
      minimums[target.dataset.sector] = target.valueAsNumber;
      markDirty();
    }
  });
  syncButton.onclick = () => {
    rows.push(...missing().map(newRow));
    draw();
    markDirty();
  };
  async function save(generate = false) {
    if (busy || !rows.length || !form.reportValidity()) return;
    busy = true;
    ++generation;
    reviewControls();
    status.textContent = generate ? 'Gerando rascunho…' : 'Salvando escala…';
    try {
      const saved = await scheduleService.save({
        id: week, _version: record?._version, generate, minimums,
        assignments: rows.map(({ employeeId, days }) => ({ employeeId, days })),
      });
      if (!root.isConnected) return;
      apply(employees, saved);
      status.textContent = generate ? 'Rascunho gerado e salvo. Confira os horários e ajuste o que precisar.' : 'Escala salva. Veja a conferência de horários abaixo.';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      busy = false;
      reviewControls();
    }
  }
  genButton.onclick = () => save(true);
  form.onsubmit = (event) => {
    event.preventDefault();
    return save();
  };
  apply(employees, record);
  watchSchedule(root, async () => {
    if (busy) return;
    const current = generation;
    const result = await loadWeek(week);
    if (!root.isConnected || current !== generation || busy) return;
    if (dirty) {
      employees = result[0];
      if (result[1]?._version !== record?._version) {
        status.textContent = 'A escala mudou em outra sessão. Seus ajustes não foram descartados; recarregue antes de salvar.';
      }
      reviewControls();
    } else apply(...result);
  });
}
