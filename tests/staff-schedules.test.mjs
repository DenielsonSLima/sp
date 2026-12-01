import test from 'node:test';
import assert from 'node:assert/strict';
import { monday, addDays, hours } from '../interno/escala/dates.js';
import { isCadastroAllowed, isModuleAllowed, resolveCadastro, resolveRoute } from '../interno/modules.js';

test('Escala e Funcionários respeitam a permissão Escala', () => {
  assert.equal(resolveRoute('#escala'), 'escala');
  assert.equal(resolveCadastro('#cadastros/funcionarios'), 'funcionarios');
  assert.equal(isModuleAllowed('escala', ['cadastros']), false);
  assert.equal(isCadastroAllowed('funcionarios', ['cadastros']), false);
  assert.equal(isCadastroAllowed('funcionarios', ['cadastros', 'escala']), true);
});
test('semana começa na segunda e atravessa meses e anos corretamente', () => {
  assert.equal(monday('2026-12-06'), '2026-11-30');
  assert.equal(monday('2026-12-07'), '2026-12-07');
  assert.equal(addDays('2026-12-28', 6), '2027-01-03');
  assert.equal(hours(690), '11h30');
});

import { periodRange, weeksInRange, planExport } from '../interno/escala/export-periods.js';

test('PDF semanal atravessa mês; quinzenal corta em 15/16 e mensal respeita fevereiro bissexto', () => {
  assert.deepEqual(periodRange('2026-12-01','weekly'),{start:'2026-11-30',end:'2026-12-06'});
  assert.deepEqual(periodRange('2026-12-15','fortnight'),{start:'2026-12-01',end:'2026-12-15'});
  assert.deepEqual(periodRange('2026-12-16','fortnight'),{start:'2026-12-16',end:'2026-12-31'});
  const month = periodRange('2028-02-06','monthly');
  assert.equal(month.end,'2028-02-29');
  assert.equal(weeksInRange(month).flatMap(({ days }) => days).length,29);
  assert.equal(weeksInRange(month)[0].days[0].date,month.start);
});
test('exporta somente o setor selecionado, corta os dias e nunca carrega CPF no modelo', () => {
  const range=periodRange('2026-12-16','fortnight');
  const row={name:'Ana',sector:'Caixa',cpf:'12345678909',signedOn:'2024-01-01',days:Array(7).fill(null)};
  const records=weeksInRange(range).map((_,index)=>({record:index===0?{_version:1}:null,draft:{assignments:[row,{...row,sector:'Padaria'}]}}));
  const result=planExport(range,records,'Caixa');
  assert.equal(result[0].rows[0].shifts.length,5);
  assert.equal(result[0].rows.length,1);
  assert.equal(result[0].draft,false);
  assert.equal(result[1].draft,true);
  assert.ok(!JSON.stringify(result).includes(row.cpf));
});
