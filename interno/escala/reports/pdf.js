import { createPdfBytes, MAX_PDF_PAGES } from '../../promocoes/pdf.js';
import { scheduleStatuses } from '../hooks/use-week-draft.js';
import { formatMinutes } from '../views/week-board.js';
import { shortDayLabel, weekdayLabel } from '../views/week-dates.js';
import { formattedRange, reportKinds } from './data.js';

const widthMm = 297;
const heightMm = 210;
const width = widthMm * 6;
const height = heightMm * 6;
const left = 78;
const right = width - left;
const pageWidth = right - left;
const bottom = height - 90;
const maxBytes = 50_000_000;
const collator = new Intl.Collator('pt-BR');
const ink = '#252b35';
const muted = '#505a67';

function setFont(context, size, bold = false) {
  context.font = `${bold ? 700 : 400} ${size}px Arial, sans-serif`;
}

function wrap(context, value, maxWidth) {
  const lines = [];
  let line = '';
  for (const word of String(value).trim().split(/\s+/)) {
    const combined = line ? `${line} ${word}` : word;
    if (context.measureText(combined).width <= maxWidth) {
      line = combined;
      continue;
    }
    if (line) lines.push(line);
    line = '';
    for (const character of word) {
      if (line && context.measureText(line + character).width > maxWidth) {
        lines.push(line);
        line = '';
      }
      line += character;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function groupBySector(entries) {
  const groups = new Map();
  for (const entry of entries) {
    if (!groups.has(entry.sectorId)) groups.set(entry.sectorId, { name: entry.sectorName, entries: [] });
    groups.get(entry.sectorId).entries.push(entry);
  }
  return [...groups.values()].sort((a, b) => collator.compare(a.name, b.name));
}

const filenamePart = text => String(text ?? '')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9]+/g, '-')
  .replace(/^-+|-+$/g, '').toLowerCase().slice(0, 48);

export async function generateStaffReportPdf(report, { companyName, documentRef = globalThis.document } = {}) {
  if (!report.sections.length) throw new Error('Nenhuma escala salva foi encontrada neste período.');
  if (!documentRef) throw new Error('O navegador não conseguiu preparar o PDF.');
  await documentRef.fonts?.ready;
  const group = { widthMm, heightMm, pages: [] };
  const images = new Map();
  const rangeLabel = formattedRange(report.range.start, report.range.end);
  const filterLabel = report.sector ? `Setor: ${report.sector.name}` : 'Todos os setores';
  const missing = report.missing.map(item => formattedRange(item.start, item.end)).join(' / ');
  let canvas, context, y, columns, pageNumber = 0, totalBytes = 0;

  function draw(value, x, top, { size = 22, bold = false, color = ink, align = 'left' } = {}) {
    setFont(context, size, bold);
    context.fillStyle = color;
    context.textAlign = align;
    context.textBaseline = 'top';
    context.fillText(value, x, top);
  }

  function fill(x, top, span, depth, color) {
    context.fillStyle = color;
    context.fillRect(x, top, span, depth);
  }

  function wrapAt(value, maxWidth, size, bold = false) {
    setFont(context, size, bold);
    return wrap(context, value, maxWidth);
  }

  function openPage(section) {
    if (++pageNumber > MAX_PDF_PAGES) throw new Error('O PDF ultrapassa 200 páginas. Selecione um setor ou um período menor.');
    canvas = documentRef.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('O navegador não conseguiu preparar a página do PDF.');
    fill(0, 0, width, height, '#ffffff');
    fill(left, 47, 53, 5, '#ba1c2b');
    y = 66;
    for (const line of wrapAt(companyName || 'Supermercado do Povo', pageWidth, 22, true)) {
      draw(line, left, y, { size: 22, bold: true, color: '#a31624' });
      y += 25;
    }
    draw('Escala de trabalho', left, y + 4, { size: 41, bold: true });
    y += 57;
    for (const line of wrapAt(`${reportKinds[report.range.kind]}  |  ${rangeLabel}  |  ${filterLabel}`, pageWidth, 23)) {
      draw(line, left, y, { size: 23, color: muted });
      y += 27;
    }
    if (missing) {
      const lines = wrapAt(`Dias sem escala salva: ${missing}`, pageWidth - 28, 20);
      fill(left, y + 7, pageWidth, lines.length * 24 + 15, '#fff4d9');
      lines.forEach((line, index) => draw(line, left + 14, y + 14 + index * 24, { size: 20, color: '#614606' }));
      y += lines.length * 24 + 31;
    } else {
      y += 16;
    }
    const sliceLabel = formattedRange(section.dates[0], section.dates.at(-1));
    draw(`Datas nesta folha: ${sliceLabel}`, left, y, { size: 23, bold: true });
    y += 35;
    const employeeWidth = 330;
    const totalWidth = section.dates.length === 7 ? 135 : 0;
    const dayWidth = (pageWidth - employeeWidth - totalWidth) / section.dates.length;
    columns = { employeeWidth, totalWidth, dayWidth };
    fill(left, y, pageWidth, 57, '#edf0f4');
    draw('Funcionário', left + 12, y + 19, { size: 22, bold: true });
    for (const [index, date] of section.dates.entries()) {
      const x = left + employeeWidth + (index + 0.5) * dayWidth;
      draw(weekdayLabel(date).toLocaleUpperCase('pt-BR'), x, y + 8, { size: 18, bold: true, align: 'center' });
      draw(shortDayLabel(date), x, y + 31, { size: 18, color: muted, align: 'center' });
    }
    if (totalWidth) draw('Total semanal', right - totalWidth / 2, y + 20, { size: 17, bold: true, align: 'center' });
    y += 57;
  }

  async function finishPage() {
    fill(left, height - 74, pageWidth, 2, '#d7dce3');
    draw('Horário local de Maceió. Intervalos em minutos.', left, height - 56, { size: 18, color: muted });
    draw(`Página ${pageNumber}`, right, height - 56, { size: 18, color: muted, align: 'right' });
    const jpeg = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.93));
    if (!jpeg || jpeg.type !== 'image/jpeg') throw new Error('O navegador não conseguiu gravar a página do PDF.');
    totalBytes += jpeg.size;
    if (totalBytes > maxBytes) throw new Error('O PDF ultrapassa 50 MB. Selecione um setor ou um período menor.');
    const token = pageNumber;
    images.set(token, { bytes: new Uint8Array(await jpeg.arrayBuffer()), width, height });
    group.pages.push([{ offer: token, xMm: 0, yMm: 0, widthMm, heightMm }]);
    canvas.width = canvas.height = 1;
  }

  function groupHeading(name, continued) {
    const label = continued ? `${name} (continuação)` : name;
    const lines = wrapAt(label, pageWidth - 24, 21, true);
    fill(left, y, pageWidth, lines.length * 24 + 14, '#f2f4f7');
    lines.forEach((line, index) => draw(line, left + 12, y + 8 + 24 * index, { size: 21, bold: true }));
    y += lines.length * 24 + 14;
  }

  function rowLines(entry) {
    return wrapAt(entry.name, columns.employeeWidth - 24, 21, true);
  }
  const rowHeight = lines => Math.max(61, lines.length * 24 + 18);

  function paintRow(entry, lines, index) {
    const depth = rowHeight(lines);
    if (index % 2) fill(left, y, pageWidth, depth, '#f9fafb');
    lines.forEach((line, row) => draw(line, left + 12, y + 12 + 24 * row, { size: 21, bold: true }));
    const { employeeWidth, totalWidth, dayWidth } = columns;
    for (const [offset, day] of entry.days.entries()) {
      const boundary = left + employeeWidth + offset * dayWidth;
      const x = boundary + dayWidth / 2;
      fill(boundary, y, 1, depth, '#dfe4ea');
      if (day.status === 'work' && day.start && day.end) {
        draw(`${day.start} - ${day.end}`, x, y + 12, { size: 21, bold: true, align: 'center' });
        if (day.breakMinutes) {
          draw(`Intervalo ${day.breakMinutes} min`, x, y + 37, { size: 16, color: muted, align: 'center' });
        }
      } else {
        draw(scheduleStatuses[day.status] || scheduleStatuses.unassigned, x, y + 20, { size: 20, color: muted, align: 'center' });
      }
    }
    if (totalWidth) {
      fill(right - totalWidth, y, 1, depth, '#dfe4ea');
      draw(formatMinutes(entry.weeklyMinutes), right - totalWidth / 2, y + 19, { size: 20, bold: true, align: 'center' });
    }
    y += depth;
    fill(left, y - 1, pageWidth, 1, '#e3e7eb');
  }

  try {
    for (const section of report.sections) {
      openPage(section);
      const sectors = groupBySector(section.entries);
      if (!sectors.length) draw('Nenhum funcionário neste recorte da escala salva.', left + 12, y + 22, { color: muted });
      for (const sector of sectors) {
        const entries = [...sector.entries].sort((a, b) => collator.compare(a.name, b.name));
        const groupDepth = wrapAt(sector.name, pageWidth - 24, 21, true).length * 24 + 14;
        if (y + groupDepth + rowHeight(rowLines(entries[0])) > bottom) {
          await finishPage();
          openPage(section);
        }
        groupHeading(sector.name, false);
        for (const [index, employee] of entries.entries()) {
          const lines = rowLines(employee);
          if (y + rowHeight(lines) > bottom) {
            await finishPage();
            openPage(section);
            groupHeading(sector.name, true);
          }
          paintRow(employee, lines, index);
        }
      }
      await finishPage();
    }
    const bytes = createPdfBytes(group, images);
    const suffix = report.sector ? filenamePart(report.sector.name) : 'todos-setores';
    return {
      name: `escala-${report.range.start}-${report.range.end}-${suffix || 'setor'}.pdf`,
      blob: new Blob([bytes], { type: 'application/pdf' }),
      pages: group.pages.length,
    };
  } finally {
    if (canvas) canvas.width = canvas.height = 1;
  }
}
