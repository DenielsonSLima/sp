import { escapeHtml } from '../../shared/ui.js';
import { employeeSectors } from '../cadastros/funcionarios/queries.js';
import { addDays, dayLabel, hours, weekdays } from './dates.js';

const shiftOptions = Object.freeze({
  unset: 'A definir', open: '7h às 15h', middle: '9h às 17h', close: '11h às 19h', off: 'Folga',
});
const rowMarkup = (row, week) => `<tr><th scope="row">${escapeHtml(row.name)}</th>
  ${row.days.map((value, day) => `<td data-column="${day}"><select data-native-select data-worker="${escapeHtml(row.employeeId)}" data-day="${day}"
    aria-label="${escapeHtml(row.name)}, ${weekdays[day]}, ${dayLabel(addDays(week, day))}">
    ${Object.entries(shiftOptions).map(([key, label]) => `<option value="${key}" ${key === value ? 'selected' : ''}>${label}</option>`).join('')}
  </select></td>`).join('')}</tr>`;

const groupMarkup = (sector, rows, week, minimum) => `<section class="card staff-sector">
  <div class="staff-sector-head"><h2>${escapeHtml(sector)}</h2>
    <label>Mínimo por horário <input name="minimum" data-sector="${escapeHtml(sector)}" type="number"
      min="0" max="20" step="1" required value="${escapeHtml(String(minimum))}"></label></div>
  ${rows.length ? `<div class="staff-table-scroll" role="region" tabindex="0" aria-label="Escala: ${escapeHtml(sector)}">
    <table class="staff-table"><thead><tr><th scope="col">Funcionário</th>
      ${weekdays.map((d, i) => `<th scope="col" data-column="${i}">${d}<small>${dayLabel(addDays(week, i))}</small></th>`).join('')}
    </tr></thead><tbody>${rows.map((row) => rowMarkup(row, week)).join('')}</tbody></table></div>`
    : '<p>Nenhum funcionário nesta semana para este setor.</p>'}
</section>`;

export function scheduleGroups(rows, week, minimums) {
  return employeeSectors.filter((sector) => rows.some((row) => row.sector === sector) || Object.hasOwn(minimums, sector))
    .map((sector) => groupMarkup(sector, rows.filter((row) => row.sector === sector), week, minimums[sector] ?? 1)).join('');
}

export function scheduleAlerts(record, week) {
  if (!record) return '<p>Salve ou gere um rascunho para conferir se falta alguém.</p>';
  const rows = record.alerts ?? [];
  const review = record.assignments.filter(({ days }) => days.filter((code) => code === 'off').length !== 2 || days.includes('unset'));
  const check = review.length ? `<p><strong>${review.length} pessoa(s) para revisar:</strong> faltam turnos ou a semana não tem 5 dias de trabalho e 2 de folga.</p>` : '';
  if (!rows.length) return `${check}<p>A escala salva cobre o mínimo nos setores configurados, mesmo durante os intervalos.</p>`;
  return `${check}<details ${rows.length <= 8 ? 'open' : ''}><summary><strong>${rows.length} horário(s) abaixo do mínimo</strong></summary>
    <ul>${rows.map((item) => `<li><strong>${escapeHtml(item.sector)}:</strong> ${weekdays[item.day]}, ${dayLabel(addDays(week, item.day))},
      ${hours(item.from)} às ${hours(item.to)} · ${item.staffed} de ${item.minimum} pessoa(s).</li>`).join('')}</ul></details>`;
}
