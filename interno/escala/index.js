import { getDataContext } from '../../shared/data/api.js';
import { openAbsences, openShiftExchange } from './adjustments/index.js';
import { loadWeek } from './queries.js';
import { watchStaff } from './realtime.js';
import { openStaffReport } from './reports/index.js';
import { saveWeek, staffError } from './services.js';
import { createWeekDraft } from './hooks/use-week-draft.js';
import { confirmScheduleDiscard, openDayEditor } from './views/day-editor.js';
import { formatMinutes, renderScheduleBoard, renderScheduleIssues, scheduleLayout } from './views/week-board.js';
import { currentMonday, shiftDay, weekLabel } from './views/week-dates.js';

const sameSnapshot = (previous, next) => JSON.stringify(previous) === JSON.stringify(next);
const contextKey = () => {
  const context = getDataContext();
  return context ? JSON.stringify([context.companyId, context.user?.id, context.company?.role]) : null;
};
function validateSnapshot(week, snapshot) {
  if (snapshot?.week !== week || !Array.isArray(snapshot.entries)) {
    throw new Error('A resposta da escala está incompleta.');
  }
}

export async function render(root) {
  root.innerHTML = scheduleLayout();
  const section = root.querySelector('.schedule');
  const board = section.querySelector('[data-schedule-board]');
  const issues = section.querySelector('[data-schedule-issues]');
  const period = section.querySelector('[data-schedule-period]');
  const summary = section.querySelector('[data-schedule-summary]');
  const modelLink = summary.querySelector('.schedule-model-link');
  const targetHours = summary.querySelector('.schedule-summary-total');
  const status = section.querySelector('[data-schedule-status]');
  const warning = section.querySelector('[data-schedule-warning]');
  const saveLabel = section.querySelector('[data-schedule-save-label]');
  const buttons = Object.fromEntries(
    [...section.querySelectorAll('[data-schedule-action]')].map(button => [button.dataset.scheduleAction, button]),
  );
  const ownerScope = contextKey();
  const listeners = new AbortController();
  const drafts = new Map();
  const incoming = new Map();
  let week = currentMonday();
  let requestId = 0;
  let loading = true;
  let saving = false;
  let disposed = false;
  let refreshAfterSave = false;
  let fetchError = '';
  let feedback = '';
  let dismissDialog = null;
  let issueMarkup = '';
  const current = () => !disposed && section.isConnected && ownerScope === contextKey();
  const draftForWeek = () => drafts.get(week);
  const canEdit = draft => !!draft?.snapshot.modelId && !saving;
  const canSave = draft => canEdit(draft) && !!draft.snapshot.entries.length &&
    (draft.dirty || draft.snapshot._version == null);

  function paintState() {
    const draft = draftForWeek();
    const snapshot = draft?.snapshot;
    period.textContent = weekLabel(week);
    buttons.previous.disabled = saving;
    buttons.next.disabled = saving;
    buttons.today.disabled = saving || week === currentMonday();
    buttons.absences.disabled = saving;
    buttons.exchange.disabled = !canEdit(draft) || (snapshot?.entries.length ?? 0) < 2;
    buttons.report.disabled = saving;
    buttons.save.disabled = !canSave(draft);
    saveLabel.textContent = saving ? 'Salvando…' : 'Salvar escala';
    buttons.discard.hidden = !draft?.dirty;
    buttons.discard.disabled = saving;
    const message = fetchError || (incoming.has(week) && draft?.dirty
      ? 'Os dados desta semana mudaram. Seu rascunho foi preservado.'
      : '');
    warning.textContent = message;
    warning.hidden = !message;
    status.textContent = feedback || (draft?.dirty ? 'Alterações no rascunho desta semana.' : '');
    summary.hidden = !snapshot?.modelId;
    modelLink.textContent = snapshot?.modelName ? `Modelo: ${snapshot.modelName}` : 'Modelo de escala';
    const workingDays = snapshot?.workingDays;
    const arrangement = workingDays ? ` · ${workingDays}×${7 - workingDays}` : '';
    targetHours.textContent = snapshot?.weeklyMinutes == null
      ? ''
      : `Jornada do modelo: ${formatMinutes(snapshot.weeklyMinutes)}${arrangement}`;
  }

  function paintBoard({ preserveFocus = true } = {}) {
    if (!current()) return;
    const draft = draftForWeek();
    const scroller = board.querySelector('.schedule-grid-wrap');
    const left = preserveFocus && scroller ? scroller.scrollLeft : 0;
    const focused = preserveFocus ? section.ownerDocument.activeElement : null;
    const slot = focused?.dataset?.scheduleEmployee ? focused.dataset : null;
    const scrollFocused = focused === scroller;
    const nextIssues = draft?.snapshot.modelId ? renderScheduleIssues(draft.snapshot.issues) : '';
    if (nextIssues !== issueMarkup) {
      issueMarkup = nextIssues;
      issues.innerHTML = nextIssues;
    }
    board.setAttribute('aria-busy', String(loading));
    if (draft) {
      board.innerHTML = renderScheduleBoard(draft);
      if (!canEdit(draft)) {
        board.querySelectorAll('[data-schedule-employee]').forEach(button => { button.disabled = true; });
      }
    } else if (loading) {
      board.innerHTML = '<div class="card schedule-empty" role="status">Carregando escala…</div>';
    } else {
      board.innerHTML = '<div class="card schedule-empty"><h2>Não foi possível abrir esta semana</h2><button class="button secondary" type="button" data-schedule-retry>Tentar novamente</button></div>';
    }
    const replacement = board.querySelector('.schedule-grid-wrap');
    if (replacement) replacement.scrollLeft = left;
    if (scrollFocused) replacement?.focus({ preventScroll: true });
    if (slot) focusSlot(slot.scheduleEmployee, slot.scheduleDate);
    paintState();
  }

  function focusSlot(employeeId, date) {
    [...board.querySelectorAll('[data-schedule-employee]')]
      .find(button => button.dataset.scheduleEmployee === employeeId && button.dataset.scheduleDate === date)
      ?.focus({ preventScroll: true });
  }

  function acceptSnapshot(requestedWeek, snapshot) {
    validateSnapshot(requestedWeek, snapshot);
    const draft = drafts.get(requestedWeek);
    if (draft) draft.replace(snapshot);
    else drafts.set(requestedWeek, createWeekDraft(snapshot));
    incoming.delete(requestedWeek);
  }

  async function refresh() {
    if (!current()) return;
    if (saving) {
      refreshAfterSave = true;
      return;
    }
    const request = ++requestId;
    const requestedWeek = week;
    if (!draftForWeek()) {
      loading = true;
      paintBoard();
    }
    let redraw = false;
    try {
      const snapshot = await loadWeek(requestedWeek);
      if (!current() || request !== requestId) return;
      validateSnapshot(requestedWeek, snapshot);
      const draft = draftForWeek();
      fetchError = '';
      if (draft && sameSnapshot(draft.snapshot, snapshot)) {
        incoming.delete(requestedWeek);
      } else if (draft && (draft.dirty || dismissDialog)) {
        incoming.set(requestedWeek, snapshot);
      } else {
        acceptSnapshot(requestedWeek, snapshot);
        redraw = true;
      }
    } catch (error) {
      if (!current() || request !== requestId) return;
      fetchError = staffError(error);
      redraw = !draftForWeek();
    } finally {
      if (current() && request === requestId) {
        loading = false;
        if (redraw) paintBoard();
        else paintState();
      }
    }
  }

  function chooseWeek(nextWeek) {
    if (week === nextWeek || saving) return;
    const previous = draftForWeek();
    if (!previous?.dirty) {
      drafts.delete(week);
      incoming.delete(week);
    }
    week = nextWeek;
    fetchError = '';
    feedback = '';
    loading = !draftForWeek();
    paintBoard({ preserveFocus: false });
    void refresh();
  }

  function closeEditor(trigger) {
    dismissDialog = null;
    const pending = incoming.get(week);
    const draft = draftForWeek();
    if (pending && !draft?.dirty) acceptSnapshot(week, pending);
    paintBoard();
    trigger?.focus({ preventScroll: true });
  }

  function editDay(button) {
    if (dismissDialog || !canEdit(draftForWeek())) return;
    const { scheduleEmployee, scheduleDate } = button.dataset;
    const draft = draftForWeek();
    const entry = draft.snapshot.entries.find(row => row.employeeId === scheduleEmployee);
    const savedDay = entry?.days.find(day => day.date === scheduleDate);
    if (!savedDay) return;
    dismissDialog = openDayEditor(section, {
      entry,
      day: draft.getDay(scheduleEmployee, savedDay),
      onApply: next => {
        draft.edit(scheduleEmployee, savedDay, next);
        feedback = '';
      },
      onClose: () => {
        if (!current()) return;
        closeEditor();
        focusSlot(scheduleEmployee, scheduleDate);
      },
    });
  }

  async function save() {
    const draft = draftForWeek();
    if (!canSave(draft)) return;
    requestId++;
    saving = true;
    fetchError = '';
    feedback = 'Salvando escala…';
    paintBoard();
    try {
      const { _version, modelId, modelVersion, draftVersion } = draft.snapshot;
      const saved = await saveWeek(week, draft.payload(), _version ?? null, { modelId, modelVersion, draftVersion });
      if (!current()) return;
      acceptSnapshot(week, saved);
      feedback = 'Escala salva.';
    } catch (error) {
      if (!current()) return;
      fetchError = staffError(error);
      feedback = '';
    } finally {
      if (current()) {
        saving = false;
        paintBoard();
        if (refreshAfterSave) {
          refreshAfterSave = false;
          void refresh();
        }
      }
    }
  }

  function openAdjustments(action) {
    if (dismissDialog || saving || !current()) return;
    const trigger = buttons[action];
    const onClose = () => { if (current()) closeEditor(trigger); };
    if (action === 'absences') {
      dismissDialog = openAbsences(section, {
        from: week, to: shiftDay(week, 6), current, onClose,
        onSaved: () => { feedback = 'Afastamento atualizado.'; void refresh(); },
      });
    } else if (action === 'exchange') {
      const draft = draftForWeek();
      dismissDialog = openShiftExchange(section, {
        draft, onClose,
        onApply: changes => {
          for (const { employeeId, originalDay, replacementDay } of changes) {
            draft.edit(employeeId, originalDay, replacementDay);
          }
          feedback = 'Troca incluída no rascunho. Salve a escala para confirmar.';
        },
      });
    } else {
      dismissDialog = openStaffReport({
        root: section, startWeek: week, companyName: getDataContext()?.company?.name,
        trigger, isCurrent: current, onClose,
      });
    }
  }

  function discard() {
    if (!draftForWeek()?.dirty || dismissDialog || saving) return;
    dismissDialog = confirmScheduleDiscard(section, () => {
      if (!current()) return;
      const draft = draftForWeek();
      acceptSnapshot(week, incoming.get(week) ?? draft.snapshot);
      feedback = '';
      fetchError = '';
      void refresh();
    }, () => {
      if (!current()) return;
      closeEditor();
      if (!buttons.discard.hidden) buttons.discard.focus();
      else if (!buttons.save.disabled) buttons.save.focus();
      else buttons.previous.focus();
    });
  }

  const signal = listeners.signal;
  buttons.previous.addEventListener('click', () => chooseWeek(shiftDay(week, -7)), { signal });
  buttons.next.addEventListener('click', () => chooseWeek(shiftDay(week, 7)), { signal });
  buttons.today.addEventListener('click', () => chooseWeek(currentMonday()), { signal });
  buttons.save.addEventListener('click', () => void save(), { signal });
  buttons.discard.addEventListener('click', discard, { signal });
  for (const action of ['absences', 'exchange', 'report']) {
    buttons[action].addEventListener('click', () => openAdjustments(action), { signal });
  }
  board.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (button?.hasAttribute('data-schedule-employee')) editDay(button);
    if (button?.hasAttribute('data-schedule-retry')) void refresh();
  }, { signal });
  function dispose() {
    if (disposed) return;
    disposed = true;
    requestId++;
    listeners.abort();
    unwatch();
    dismissDialog?.();
    drafts.clear();
    incoming.clear();
    observer.disconnect();
  }
  const unwatch = watchStaff(() => {
    if (current()) void refresh();
    else dispose();
  });
  const observer = new MutationObserver(() => {
    if (!current()) dispose();
  });
  observer.observe(section.ownerDocument.body, { childList: true, subtree: true });
  await refresh();
}
