import { heading, escapeHtml } from '../../shared/ui.js';
import { employeeSectors } from '../cadastros/funcionarios/queries.js';
import { weekdays } from './dates.js';
import { defaultRule, ruleFor, parseTime, timeValue } from './rules.js';
import { scheduleService } from './services.js';
import { watchRules } from './realtime.js';

const timeField = (label, name, value) => `<label>${label}<input required type="time" name="${name}" value="${timeValue(value)}"></label>`;

function ruleFields(rule) {
  return `<div class="staff-rule-grid">
    ${timeField('Segunda a sábado: abre', 'weekdayOpen', rule.weekdayOpen)}
    ${timeField('Segunda a sábado: fecha', 'weekdayClose', rule.weekdayClose)}
    ${timeField('Domingo: abre', 'sundayOpen', rule.sundayOpen)}
    ${timeField('Domingo: fecha', 'sundayClose', rule.sundayClose)}
    <label>Carga semanal (h)<input required type="number" name="weeklyHours" min="1" max="72" step="1" value="${Math.floor(rule.weeklyMinutes / 60)}"></label>
    <label>Minutos adicionais<input required type="number" name="extraMinutes" min="0" max="59" step="1" value="${rule.weeklyMinutes % 60}"></label>
    <label>Mínimo de pessoas por horário<input required type="number" name="minimum" min="0" max="20" step="1" value="${rule.minimum}"></label>
  </div><fieldset class="staff-blocked"><legend>Dias em que ninguém folga</legend>
    ${weekdays.map((day, i) => `<label><input type="checkbox" name="blockedDays" value="${i}" ${rule.blockedDays.includes(i) ? 'checked' : ''}> ${day}</label>`).join('')}</fieldset>`;
}

export async function renderRuleSettings(root) {
  root.innerHTML = `<div class="page-heading-actions">${heading('ESCALA', 'Configurar escala', 'Defina o padrão da loja e ajuste os setores que trabalham diferente.')}
    <a class="button secondary" href="#escala">Voltar à escala</a></div><div class="staff-rule-editor"></div>`;
  return mountRuleEditor(root.querySelector('.staff-rule-editor'));
}

export async function mountRuleEditor(root, { companyOnly = false } = {}) {
  let existing = await scheduleService.settings();
  if (!root.isConnected) return;
  const fromRecord = (record) => structuredClone(record ?? { common: defaultRule, sectors: {} });
  let settings = fromRecord(existing), selected = '', dirty = false, busy = false;
  root.innerHTML = `<section class="card staff-settings">
      ${companyOnly ? '<h2>Horário e carga semanal da empresa</h2><p>Este é o padrão das novas escalas. Se um setor tem regras próprias, elas prevalecem.</p>' :
      `<label>Configurar para <select name="sector" data-native-select>
        <option value="">Toda a loja</option>${employeeSectors.map((s) => `<option>${escapeHtml(s)}</option>`).join('')}
      </select></label>`}
      <form><div class="staff-settings-body"></div><button type="submit" class="button primary">Salvar regras</button></form>
      <p role="status" aria-live="polite"></p>
    </section>`;
  const chooser = root.querySelector('[name=sector]');
  const form = root.querySelector('form');
  const content = root.querySelector('.staff-settings-body');
  const status = root.querySelector('[role=status]');
  function draw() {
    const own = selected && Object.hasOwn(settings.sectors, selected);
    content.innerHTML = `${selected ? `<p><label><input type="checkbox" name="custom" ${own ? 'checked' : ''}> Usar regras próprias para ${escapeHtml(selected)}</label></p>` : ''}
      <fieldset class="staff-rule-fields" ${selected && !own ? 'disabled' : ''}>${ruleFields(ruleFor(settings, selected))}</fieldset>`;
  }
  function collect() {
    if (selected && !form.elements.custom?.checked) {
      delete settings.sectors[selected];
      return;
    }
    const fields = new FormData(form);
    const value = {
      weekdayOpen: parseTime(fields.get('weekdayOpen')), weekdayClose: parseTime(fields.get('weekdayClose')),
      sundayOpen: parseTime(fields.get('sundayOpen')), sundayClose: parseTime(fields.get('sundayClose')),
      weeklyMinutes: Number(fields.get('weeklyHours')) * 60 + Number(fields.get('extraMinutes')),
      blockedDays: fields.getAll('blockedDays').map(Number), minimum: Number(fields.get('minimum')),
    };
    if (selected) settings.sectors[selected] = Object.fromEntries(Object.entries(value)
      .filter(([key, setting]) => JSON.stringify(setting) !== JSON.stringify(settings.common[key])));
    else settings.common = value;
  }
  if (chooser) chooser.onchange = () => {
    if (!form.reportValidity()) { chooser.value = selected; return; }
    collect();
    selected = chooser.value;
    draw();
  };
  form.oninput = () => { dirty = true; status.textContent = 'Alterações ainda não salvas.'; };
  form.onchange = (event) => {
    if (event.target.name === 'custom') {
      if (event.target.checked) settings.sectors[selected] = {};
      else delete settings.sectors[selected];
      draw();
    }
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (busy) return;
    collect();
    busy = true;
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    if (chooser) chooser.disabled = true;
    try {
      const saved = await scheduleService.saveSettings({ common: settings.common, sectors: settings.sectors, _version: existing?._version });
      if (!root.isConnected) return;
      existing = saved;
      settings = fromRecord(saved);
      dirty = false;
      draw();
      status.textContent = 'Regras salvas. As semanas ainda não salvas vão usar estas regras.';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      busy = false;
      btn.disabled = false;
      if (chooser) chooser.disabled = false;
    }
  };
  draw();
  watchRules(root, async () => {
    if (dirty || busy) return;
    const next = await scheduleService.settings();
    if (!root.isConnected || dirty || busy) return;
    existing = next;
    settings = fromRecord(next);
    draw();
  });
}
