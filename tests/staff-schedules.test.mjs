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
