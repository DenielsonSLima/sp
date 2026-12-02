import { loadWeek } from '../queries.js';
import { staffError } from '../services.js';
import { allSectors, formattedRange, prepareReportData, reportKinds, reportRange, selectReportSector } from './data.js';
import { generateStaffReportPdf } from './pdf.js';

export function openStaffReport({ root, startWeek, companyName, trigger, isCurrent = () => root.isConnected, onClose }) {
  const document = root.ownerDocument;
  const dialog = document.createElement('dialog');
  dialog.className = 'schedule-report-dialog';
  dialog.setAttribute('aria-labelledby', 'schedule-report-title');
  dialog.innerHTML = `
    <form class="schedule-report-form">
      <header>
        <h2 id="schedule-report-title">Exportar escala em PDF</h2>
        <p>O relatório usa as escalas salvas no período.</p>
      </header>
      <fieldset data-report-controls>
        <legend>Período</legend>
        <div class="schedule-report-kinds">
          ${Object.entries(reportKinds).map(([id, label]) => `
            <label><input type="radio" name="kind" value="${id}" ${id === 'week' ? 'checked' : ''}>${label}</label>
          `).join('')}
        </div>
        <label data-report-date hidden>Primeiro dia do período<input name="date" type="date"></label>
        <label data-report-month hidden>Mês<input name="month" type="month" placeholder="AAAA-MM" pattern="[0-9]{4}-[0-9]{2}"></label>
        <label>Setor<select name="sector"><option value="*">Todos os setores</option></select></label>
        <p class="schedule-report-range" data-report-range></p>
      </fieldset>
      <p class="schedule-report-status" role="status" aria-live="polite" data-report-status></p>
      <div class="schedule-report-output" data-report-output hidden>
        <a class="button primary" data-pdf-download>Baixar PDF</a>
        <a class="button secondary" data-pdf-preview target="_blank" rel="noopener">Abrir para imprimir</a>
      </div>
      <footer>
        <button class="button secondary" type="button" data-report-close>Fechar</button>
        <button class="button primary" type="submit" disabled>Gerar PDF</button>
      </footer>
    </form>`;
  const form = dialog.querySelector('form');
  const controls = form.querySelector('[data-report-controls]');
  const dateInput = form.elements.namedItem('date');
  const monthInput = form.elements.namedItem('month');
  const sectorInput = form.elements.namedItem('sector');
  const rangeLabel = form.querySelector('[data-report-range]');
  const status = form.querySelector('[data-report-status]');
  const submit = form.querySelector('[type=submit]');
  const output = form.querySelector('[data-report-output]');
  const download = form.querySelector('[data-pdf-download]');
  const preview = form.querySelector('[data-pdf-preview]');
  const window = document.defaultView;
  let data, reportUrl, revision = 0, disposed = false;

  const active = () => !disposed && dialog.open && root.isConnected && isCurrent();
  const showStatus = text => { status.textContent = text; };

  function clearOutput() {
    if (reportUrl) URL.revokeObjectURL(reportUrl);
    reportUrl = undefined;
    output.hidden = true;
    download.removeAttribute('href');
    preview.removeAttribute('href');
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    revision++;
    observer.disconnect();
    window.removeEventListener('hashchange', dispose);
    clearOutput();
    data = undefined;
    if (dialog.open) dialog.close();
    dialog.remove();
    onClose?.();
    if (trigger?.isConnected && isCurrent()) trigger.focus({ preventScroll: true });
  }

  function replaceSectorOptions(sectors) {
    const selected = sectorInput.value;
    sectorInput.replaceChildren(
      new window.Option('Todos os setores', allSectors),
      ...sectors.map(({ id, name }) => new window.Option(name, id)),
    );
    sectorInput.value = sectors.some(item => item.id === selected) ? selected : allSectors;
  }

  function readyStatus() {
    if (!data.sections.length) return 'Nenhuma escala salva foi encontrada neste período.';
    if (data.missing.length) return 'Há dias sem escala salva. Eles ficam identificados no PDF.';
    return '';
  }

  async function loadPeriod() {
    const request = ++revision;
    const kind = form.elements.namedItem('kind').value;
    form.querySelector('[data-report-date]').hidden = kind !== 'fortnight';
    form.querySelector('[data-report-month]').hidden = kind !== 'month';
    dateInput.disabled = kind !== 'fortnight';
    monthInput.disabled = kind !== 'month';
    dateInput.required = kind === 'fortnight';
    monthInput.required = kind === 'month';
    submit.disabled = true;
    sectorInput.disabled = true;
    data = undefined;
    clearOutput();
    let range;
    try {
      range = reportRange(kind, startWeek, dateInput.value, monthInput.value);
    } catch (error) {
      rangeLabel.textContent = '';
      showStatus(error.message);
      return;
    }
    rangeLabel.textContent = formattedRange(range.start, range.end);
    showStatus('Consultando escalas salvas…');
    try {
      const snapshots = await Promise.all(range.weeks.map(({ week }) => loadWeek(week)));
      if (!active() || request !== revision) return;
      data = prepareReportData(range, snapshots);
      replaceSectorOptions(data.sectors);
      showStatus(readyStatus());
      sectorInput.disabled = !data.sectors.length;
      submit.disabled = !data.sections.length;
    } catch (error) {
      if (active() && request === revision) showStatus(staffError(error));
    }
  }

  async function generate() {
    if (!active() || controls.disabled || !data?.sections.length) return;
    const selected = sectorInput.value || allSectors;
    clearOutput();
    controls.disabled = submit.disabled = true;
    showStatus('Preparando o PDF…');
    try {
      const file = await generateStaffReportPdf(selectReportSector(data, selected), { companyName, documentRef: document });
      if (!active()) return;
      reportUrl = URL.createObjectURL(file.blob);
      download.href = preview.href = reportUrl;
      download.download = file.name;
      output.hidden = false;
      showStatus(`${file.pages} ${file.pages === 1 ? 'página pronta' : 'páginas prontas'} em A4 horizontal.`);
      download.focus();
    } catch (error) {
      if (active()) showStatus(error.message || 'Não foi possível gerar o PDF.');
    } finally {
      if (active()) controls.disabled = submit.disabled = false;
    }
  }

  form.addEventListener('change', event => {
    if (event.target === sectorInput && data) {
      clearOutput();
      showStatus(readyStatus());
    } else {
      void loadPeriod();
    }
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    void generate();
  });
  form.querySelector('[data-report-close]').addEventListener('click', dispose);
  dialog.addEventListener('close', dispose, { once: true });
  const observer = new MutationObserver(() => {
    if (!root.isConnected || !dialog.isConnected || !isCurrent()) dispose();
  });
  observer.observe(document.body, { childList: true, subtree: true });
  window.addEventListener('hashchange', dispose);
  dateInput.value = startWeek;
  monthInput.value = startWeek.slice(0, 7);
  root.append(dialog);
  dialog.showModal();
  void loadPeriod();
  return dispose;
}
