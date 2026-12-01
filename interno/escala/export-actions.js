import { openPdfDialog } from '../../shared/components/pdf-viewer/index.js';
import { getDataContext } from '../../shared/data/api.js';
import { periodRange, weeksInRange, periodLabels } from './export-periods.js';
import { loadWeek } from './queries.js';

export function bindScheduleExport(root, { getReference, getSector, isDirty }) {
  const button = root.querySelector('.staff-export-button');
  const select = root.querySelector('[name=pdf-period]');
  const status = root.querySelector('.staff-status');
  button.onclick = async () => {
    if (isDirty()) {
      status.textContent = 'Salve os ajustes da semana antes de exportar.';
      return;
    }
    const reference = getReference(), period = select.value, sector = getSector();
    const company = getDataContext()?.company?.name || 'Supermercado do Povo';
    await openPdfDialog(root, {
      title: `Escala ${periodLabels[period].toLocaleLowerCase('pt-BR')}${sector ? ' · ' + sector : ''}`,
      generate: async () => {
        const range = periodRange(reference, period);
        const [{ generateSchedulePdf }, ...records] = await Promise.all([
          import('./export-pdf.js'),
          ...weeksInRange(range).map(({ week }) => loadWeek(week)),
        ]);
        return generateSchedulePdf({ reference, period, range, records, sector, company });
      },
    }, button);
  };
}
