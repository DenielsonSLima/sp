import { escapeHtml as escape, heading } from '../../../shared/ui.js';
import { icon } from '../../../shared/icons.js';
import { scheduleStatuses } from '../hooks/use-week-draft.js';
import { longDayLabel, shortDayLabel, weekDates, weekdayLabel } from './week-dates.js';

const names = new Intl.Collator('pt-BR');
const caption = 'Escala por funcionário e dia';

export function formatMinutes(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  const minutes = Number(value);
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return remainder ? `${hours}h ${remainder}min` : `${hours}h`;
}

export function scheduleLayout() {
  return `
    <section class="schedule">
      <div class="schedule-heading">
        ${heading('PESSOAS', 'Escala semanal')}
        <div class="schedule-actions">
          <button class="button secondary" type="button" data-schedule-action="absences">Afastamentos</button>
          <button class="button secondary" type="button" data-schedule-action="exchange" disabled>Trocar turnos</button>
          <button class="button secondary" type="button" data-schedule-action="report">Exportar PDF</button>
          <button class="button secondary" type="button" data-schedule-action="discard" hidden>Descartar alterações</button>
          <button class="button primary" type="button" data-schedule-action="save" disabled>${icon('check')}<span data-schedule-save-label>Salvar escala</span></button>
        </div>
      </div>
      <div class="card schedule-toolbar">
        <div class="schedule-navigation" role="group" aria-label="Navegação entre semanas">
          <button class="button secondary schedule-arrow" type="button" data-schedule-action="previous" aria-label="Semana anterior"><span aria-hidden="true">‹</span></button>
          <div class="schedule-period">
            <span>Semana de</span>
            <h2 aria-live="polite" data-schedule-period></h2>
          </div>
          <button class="button secondary schedule-arrow" type="button" data-schedule-action="next" aria-label="Próxima semana"><span aria-hidden="true">›</span></button>
          <button class="button secondary schedule-today" type="button" data-schedule-action="today">Semana atual</button>
        </div>
        <div class="schedule-summary" data-schedule-summary hidden>
          <a class="schedule-model-link" href="#cadastros/modelos-escala"></a>
          <span class="schedule-summary-total"></span>
        </div>
      </div>
      <p class="schedule-write-status" role="status" data-schedule-status></p>
      <p class="schedule-warning" role="alert" data-schedule-warning hidden></p>
      <div data-schedule-issues></div>
      <div data-schedule-board></div>
    </section>`;
}

function groupBySector(entries) {
  const result = new Map();
  for (const entry of entries) {
    const key = entry.sectorId || '';
    if (!result.has(key)) result.set(key, { title: entry.sectorName || 'Sem setor', entries: [] });
    result.get(key).entries.push(entry);
  }
  return [...result.values()].sort((a, b) => names.compare(a.title, b.title));
}

function dayMarkup(entry, savedDay, draft) {
  const day = draft.getDay(entry.employeeId, savedDay);
  const status = Object.hasOwn(scheduleStatuses, day.status) ? day.status : 'unassigned';
  const label = scheduleStatuses[status];
  const hasHours = status === 'work' && day.start && day.end;
  const details = hasHours ? `${String(day.start).slice(0, 5)}–${String(day.end).slice(0, 5)}` : '';
  const duration = hasHours && day.workedMinutes != null ? `${formatMinutes(day.workedMinutes)} de trabalho` : '';
  const description = [entry.employeeName, longDayLabel(day.date), label, details, duration].filter(Boolean).join(', ');
  return `
    <td>
      <button class="schedule-slot" data-status="${status}"
        data-schedule-employee="${escape(entry.employeeId)}" data-schedule-date="${escape(day.date)}"
        type="button" aria-haspopup="dialog" aria-label="${escape(description)}"
        ${day.edited ? 'data-edited' : ''}>
        <span class="schedule-slot-label"><span class="schedule-dot" aria-hidden="true"></span>${label}</span>
        ${hasHours ? `<strong>${escape(details)}</strong>` : ''}
      </button>
    </td>`;
}

function employeeMarkup(entry, draft) {
  const changed = draft.hasEdits(entry.employeeId);
  return `
    <tr class="schedule-employee">
      <th scope="row" class="schedule-employee-name">${escape(entry.employeeName)}</th>
      ${entry.days.map(day => dayMarkup(entry, day, draft)).join('')}
      <td class="schedule-week-total"${changed ? ' title="Total após salvar"' : ''}>${changed ? '—' : formatMinutes(entry.weeklyMinutes)}</td>
    </tr>`;
}

export function renderScheduleBoard(draft) {
  if (!draft.snapshot.modelId && draft.snapshot._version == null) {
    return `
      <div class="card schedule-empty">
        <span class="schedule-empty-icon">${icon('modelos')}</span>
        <h2>Nenhum modelo de escala ativo</h2>
        <p>Cadastre ou ative um modelo para montar a escala desta semana.</p>
        <a class="button secondary" href="#cadastros/modelos-escala">Abrir modelos de escala</a>
      </div>`;
  }
  if (!draft.snapshot.entries.length) {
    return `
      <div class="card schedule-empty">
        <span class="schedule-empty-icon">${icon('usuarios')}</span>
        <h2>Nenhum funcionário na escala desta semana</h2>
        <p>Cadastre um funcionário para montar a escala.</p>
        <a class="button secondary" href="#cadastros/funcionarios">Abrir funcionários</a>
      </div>`;
  }
  const dates = weekDates(draft.snapshot.week);
  return `
    <div class="card schedule-grid-wrap" tabindex="0" role="region" aria-label="${caption}">
      <table class="schedule-grid">
        <thead>
          <tr>
            <th scope="col" class="schedule-employee-name">Funcionário</th>
            ${dates.map((date, index) => `
              <th scope="col"${index > 4 ? ' class="schedule-weekend"' : ''}>
                <span>${weekdayLabel(date)}</span><small>${shortDayLabel(date)}</small>
              </th>`).join('')}
            <th scope="col" class="schedule-week-total">Total</th>
          </tr>
        </thead>
        ${groupBySector(draft.snapshot.entries).map(group => `
          <tbody>
            <tr class="schedule-sector"><th scope="rowgroup" colspan="9"><span>${escape(group.title)}</span></th></tr>
            ${group.entries.sort((a, b) => names.compare(a.employeeName, b.employeeName))
              .map(entry => employeeMarkup(entry, draft)).join('')}
          </tbody>`).join('')}
      </table>
    </div>`;
}

export function renderScheduleIssues(issues) {
  if (!Array.isArray(issues) || !issues.length) return '';
  const messages = issues.map(issue => typeof issue === 'string' ? issue : issue?.message).filter(Boolean);
  if (!messages.length) return '';
  return `
    <details class="schedule-issues"${messages.length <= 3 ? ' open' : ''}>
      <summary>${messages.length} ${messages.length === 1 ? 'pendência na escala' : 'pendências na escala'}</summary>
      <ul>${messages.map(message => `<li>${escape(message)}</li>`).join('')}</ul>
    </details>`;
}
