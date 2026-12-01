import { escapeHtml } from '../../shared/ui.js';
import { employeeSectors } from '../cadastros/funcionarios/queries.js';
import { addDays, dayLabel, hours, weekdays } from './dates.js';
import { displayDuration, oldShift, ruleFor } from './rules.js';

const shiftLabel = (shift) => shift ? `${hours(shift.start)} às ${hours(shift.end)}` : 'Folga';
export const normalizeDays = (row) => row.days.map((shift) => typeof shift === 'string' ? oldShift(shift) : shift);

const rowMarkup = (row, week) => `<tr><th scope="row">${escapeHtml(row.name)}
    ${Number.isInteger(row.minutes) ? `<small>${displayDuration(row.minutes)} de ${displayDuration(row.expectedMinutes)}</small>` : ''}</th>
  ${normalizeDays(row).map((shift, day) => `<td data-column="${day}">
    <button type="button" class="button secondary staff-shift ${shift ? '' : 'staff-off'}"
      data-worker="${escapeHtml(row.employeeId)}" data-day="${day}"
      aria-label="${escapeHtml(row.name)}, ${weekdays[day]}, ${dayLabel(addDays(week, day))}: ${shiftLabel(shift)}">
      ${shiftLabel(shift)}
      ${shift?.breakStart != null ? `<small>Pausa ${hours(shift.breakStart)}–${hours(shift.breakEnd)}</small>` : ''}
    </button></td>`).join('')}</tr>`;

export function scheduleGroups(rows, week, rules, filter = '') {
  return employeeSectors.filter((sector) => filter ? sector === filter : rows.some((row) => row.sector === sector) || Object.hasOwn(rules?.sectors ?? {}, sector))
    .map((sector) => {
      const staff = rows.filter((row) => row.sector === sector);
      const rule = ruleFor(rules, sector);
      return `<section class="card staff-sector">
      <div class="staff-sector-head"><h2>${escapeHtml(sector)}</h2>
      <span>${displayDuration(rule.weeklyMinutes)} semanais · mínimo de ${rule.minimum} por horário</span></div>
      ${staff.length ? `<div class="staff-table-scroll" role="region" tabindex="0" aria-label="Escala: ${escapeHtml(sector)}">
        <table class="staff-table"><thead><tr><th scope="col">Funcionário</th>
          ${weekdays.map((d, i) => `<th scope="col" data-column="${i}">${d}<small>${dayLabel(addDays(week, i))}</small></th>`).join('')}
        </tr></thead><tbody>${staff.map((row) => rowMarkup(row, week)).join('')}</tbody></table></div>`
        : '<p>Nenhum funcionário neste setor nesta semana.</p>'}</section>`;
    }).join('');
}

export function scheduleAlerts(record, week, filter = '') {
  const rows = (record?.alerts ?? []).filter((row) => !filter || row.sector === filter);
  const assignments = (record?.assignments ?? []).filter((row) => !filter || row.sector === filter);
  const review = assignments.filter((a) => a.minutes !== a.expectedMinutes || a.daysOff !== 2);
  const extended = assignments.some((a) => a.extendedDays > 0);
  const counts = review.length ? `<p><strong>${review.length} pessoa(s) para revisar:</strong> confira a carga semanal ou os dois dias de folga.</p>` : '';
  const caution = extended ? '<p>Há dias com mais de 8h trabalhadas. Confirme a jornada aplicável com o RH antes de usar.</p>' : '';
  const list = rows.length ? `<details ${rows.length <= 8 ? 'open' : ''}><summary><strong>${rows.length} faixa(s) abaixo do mínimo</strong></summary>
    <ul>${rows.map((item) => `<li><strong>${escapeHtml(item.sector)}:</strong> ${weekdays[item.day]}, ${dayLabel(addDays(week, item.day))},
      ${hours(item.from)} às ${hours(item.to)} · ${item.staffed} de ${item.minimum} pessoa(s).</li>`).join('')}</ul></details>`
    : '<p>Nenhuma faixa abaixo do mínimo nos setores conferidos.</p>';
  return `${list}${counts}${caution}`;
}
