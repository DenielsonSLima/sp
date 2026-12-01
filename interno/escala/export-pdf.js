import { createPdfBytes } from '../promocoes/pdf.js';
import { dayLabel, hours, weekdays } from './dates.js';
import { periodLabels, planExport } from './export-periods.js';

const WIDTH = 1754, HEIGHT = 1240, MARGIN = 68, ROW_HEIGHT = 47, PAGE_ROWS = 18;
const INK = '#172235', MUTED = '#526278', RED = '#a11f2d';
const imageBlob = (canvas) => new Promise((resolve, reject) =>
  canvas.toBlob((blob) => blob ? resolve(blob) : reject(Error('Não foi possível preparar uma página.')), 'image/jpeg', .91));

export async function generateSchedulePdf({ reference, period, range, records, sector, company }) {
  const blocks = planExport(range, records, sector);
  if (!blocks.some(({ rows }) => rows.length)) throw Error('Não há funcionários para exportar neste período.');
  const pages = blocks.flatMap((block) => Array.from({ length: Math.max(1, Math.ceil(block.rows.length / PAGE_ROWS)) }, (_, i) => ({
    ...block, rows: block.rows.slice(i * PAGE_ROWS, (i + 1) * PAGE_ROWS),
  })));
  if (pages.length > 140) throw Error('O PDF ultrapassa 140 páginas. Exporte um setor ou um período menor.');
  const group = { widthMm: 297, heightMm: 210, pages: [] }, images = new Map(), previews = [];
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH; canvas.height = HEIGHT;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw Error('Seu navegador não conseguiu preparar o PDF.');
  function draw(text, x, y, size = 20, weight = 400, color = INK, maxWidth = WIDTH - 2 * MARGIN) {
    ctx.font = `${weight} ${size}px Arial, sans-serif`;
    ctx.fillStyle = color;
    ctx.textBaseline = 'middle';
    const original = String(text);
    let output = original;
    if (ctx.measureText(output).width > maxWidth) {
      while (output.length && ctx.measureText(output + '…').width > maxWidth) output = output.slice(0,-1);
      output += '…';
    }
    ctx.fillText(output, x, y);
  }
  let bytes = 0;
  try {
    for (const [index,page] of pages.entries()) {
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, WIDTH, HEIGHT);
      ctx.fillStyle = RED; ctx.fillRect(0, 0, WIDTH, 13);
      draw(company, MARGIN, 62, 24, 700, RED);
      draw(`Escala ${periodLabels[period].toLocaleLowerCase('pt-BR')}`, MARGIN, 118, 45, 700);
      draw(`${dayLabel(range.start)}/${range.start.slice(0,4)} a ${dayLabel(range.end)}/${range.end.slice(0,4)}   ·   ${sector || 'Todos os setores'}`, MARGIN, 168, 25, 400, MUTED);
      draw(`${page.label}    ·    ${page.draft ? 'RASCUNHO AUTOMÁTICO · NÃO SALVO' : 'ESCALA SALVA'}`, MARGIN, 221, 22, 700, page.draft ? RED : INK);
      const left = MARGIN, top = 252, inner = WIDTH - 2 * MARGIN, nameWidth = 310, sectorWidth = 150;
      const cellWidth = (inner - nameWidth - sectorWidth) / page.days.length;
      const dayX = (i) => left + nameWidth + sectorWidth + i * cellWidth + 10;
      ctx.fillStyle = INK; ctx.fillRect(left, top, inner, 46);
      draw('Funcionário', left + 10, top + 23, 20, 700, '#fff');
      draw('Setor', left + nameWidth + 10, top + 23, 20, 700, '#fff');
      page.days.forEach(({ date, index: d }, i) => {
        draw(`${weekdays[d].slice(0,3)} ${dayLabel(date)}`, dayX(i), top + 23, 20, 700, '#fff', cellWidth - 18);
      });
      if (!page.rows.length) draw('Nenhum funcionário para este recorte.', left + 10, top + 75, 21, 400, MUTED);
      page.rows.forEach((row, r) => {
        const y = top + 46 + r * ROW_HEIGHT;
        if (r % 2 === 0) { ctx.fillStyle = '#f2f5f9'; ctx.fillRect(left, y, inner, ROW_HEIGHT); }
        draw(row.name, left + 10, y + 24, 21, 700, INK, nameWidth - 20);
        draw(row.sector, left + nameWidth + 10, y + 24, 19, 400, MUTED, sectorWidth - 18);
        row.shifts.forEach((shift, i) => {
          const x = dayX(i);
          draw(shift ? `${hours(shift.start)} às ${hours(shift.end)}` : 'Folga', x, y + (shift?.breakStart != null ? 14 : 24),
            18, 600, shift ? INK : MUTED, cellWidth - 18);
          if (shift?.breakStart != null) {
            draw(`Pausa ${hours(shift.breakStart)}–${hours(shift.breakEnd)}`, x, y + 33, 13, 400, MUTED, cellWidth - 18);
          }
        });
      });
      draw('Confira as pausas e os horários antes de usar. Rascunhos devem ser revisados.', MARGIN, HEIGHT - 45, 19, 400, MUTED);
      draw(`Página ${index+1} de ${pages.length}`, WIDTH - 230, HEIGHT - 45, 19, 700, MUTED);
      const jpeg = await imageBlob(canvas);
      bytes += jpeg.size;
      if (bytes > 40_000_000) throw Error('O arquivo ficou grande demais. Exporte um setor ou um período menor.');
      images.set(index, { bytes: new Uint8Array(await jpeg.arrayBuffer()), width: WIDTH, height: HEIGHT });
      group.pages.push([{ offer: index, xMm: 0, yMm: 0, widthMm: 297, heightMm: 210 }]);
      previews.push(jpeg);
    }
  } finally { canvas.width = canvas.height = 1; }
  return [{
    name: `escala-${periodLabels[period].toLocaleLowerCase('pt-BR')}-${reference}.pdf`,
    blob: new Blob([createPdfBytes(group, images)], { type: 'application/pdf' }),
    pages: group.pages.length, previewPages: previews, formatLabel: 'A4 paisagem · escala de trabalho',
  }];
}
