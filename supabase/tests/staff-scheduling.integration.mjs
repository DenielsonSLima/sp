import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
const owner = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const outsider = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const member = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const week = '2026-12-07';
const nextWeek = '2026-12-14';
const openingHours = Object.fromEntries(Array.from({ length: 7 }, (_, index) => [
  index + 1, { open: '07:00', close: index === 6 ? '13:00' : '19:00' },
]));
const legacyModelFields = { weeklyMinutes: 2520, openingHours, noOffDays: [1, 6] };
const modelFields = { ...legacyModelFields, workingDays: 6 };
const changeRole = async (role, user = '') => {
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [user]);
  if (role) await db.exec(`set role ${role}`);
};
const rpc = async (name, ...args) => (await db.query(
  `select public.${name}(${args.map((_, index) => '$' + (index + 1)).join(',')}) result`, args,
)).rows[0].result;
const rowFor = (schedule, employee) => schedule.entries.find(row => row.employeeId === employee.id);

try {
  await db.exec(`create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key,email text);
    create function auth.uid() returns uuid language sql stable as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    grant usage on schema auth to authenticated,anon;
    grant execute on function auth.uid() to authenticated,anon;
    create publication supabase_realtime;`);
  for (const file of [
    '../schema.sql', '../catalog-schema.sql', '../migrations/20261031070000_brand_asset_metadata.sql',
    '../migrations/20261102040438_metadata_and_realtime_mutation.sql',
    '../migrations/20261202032420_staff_weekly_scheduling.sql',
    '../migrations/20261202033639_staff_absences_and_draft_validation.sql',
  ]) await db.exec(await readFile(new URL(file, import.meta.url), 'utf8'));

  await db.query('insert into auth.users values($1,$2),($3,$4),($5,$6)',
    [owner, 'owner@example.com', outsider, 'other@example.com', member, 'member@example.com']);
  const bootstrap = async (email, name) => (await db.query(
    'select sp_private.bootstrap_company($1,$2) id', [email, name],
  )).rows[0].id;
  const company = await bootstrap('owner@example.com', 'Loja A');
  const other = await bootstrap('other@example.com', 'Loja B');
  await db.query("insert into public.memberships(company_id,user_id,role,profile_id) values($1,$2,'member','administrator')",
    [company, member]);
  await db.query("insert into public.staff_models(company_id,name,active,data) values($1,'Jornada legada',true,$2)",
    [other, legacyModelFields]);
  const list = () => rpc('sp_staff_list', company);
  const save = (resource, record, version = null) => rpc('sp_staff_save', company, resource, record, version);
  const load = (date = week) => rpc('sp_staff_week', company, date);
  const saveWeek = (schedule, entries = schedule.entries) => rpc('sp_staff_week_save', company, schedule.week, entries,
    schedule._version, schedule.modelId, schedule.modelVersion, schedule.draftVersion);
  const listAbsences = (from = null, to = null) => rpc('sp_staff_absences', company, from, to);
  const saveAbsence = (record, version = null) => rpc('sp_staff_absence_save', company, record, version);

  await changeRole('authenticated', outsider);
  await assert.rejects(list, { code: '42501' });
  const legacyDirectory = await rpc('sp_staff_list', other);
  assert.equal(legacyDirectory.settings.workingDays, 6);
  assert.equal((await rpc('sp_staff_week', other, week)).workingDays, 6);
  const { workingDays: observedDays, ...legacyRecord } = legacyDirectory.settings;
  const updatedLegacy = await rpc('sp_staff_save', other, 'model',
    { ...legacyRecord, name: 'Jornada legada revisada' }, legacyRecord._version);
  assert.equal(updatedLegacy.workingDays, observedDays);
  const otherSector = await rpc('sp_staff_save', other, 'sector', { name: 'Outro setor' }, null);
  const otherStaff = await rpc('sp_staff_save', other, 'employee', { name: 'Pessoa de outra empresa' }, null);
  await assert.rejects(listAbsences, { code: '42501' });
  await changeRole('authenticated', member);
  await assert.rejects(list, { code: '42501' });
  await assert.rejects(listAbsences, { code: '42501' });
  await changeRole('anon');
  await assert.rejects(list, { code: '42501' });
  await assert.rejects(listAbsences, { code: '42501' });
  await changeRole('authenticated', owner);
  assert.deepEqual(await list(), { employees: [], sectors: [], models: [], settings: null });
  assert.deepEqual(await load(), { week, entries: [], weeklyMinutes: null, workingDays: null,
    modelId: null, modelName: null, modelVersion: null, issues: ['Ative um modelo antes de gerar a escala.'], _version: null, draftVersion: null });
  await assert.rejects(() => load('2026-12-08'), /segunda-feira/);
  await assert.rejects(() => rpc('sp_staff_week_save', company, week, [], null, null, null), /Ative um modelo/);
  await assert.rejects(() => db.query('select cpf from public.staff_employees'), { code: '42501' });

  const firstModel = await save('model', { name: 'Jornada atual', active: true, ...modelFields });
  const secondModel = await save('model', { name: 'Jornada futura', active: false, ...modelFields, weeklyMinutes: 2400 });
  const sector = await save('sector', { name: 'Frente de caixa', sundayMinimum: 2, sundayMaximum: 2 });
  assert.equal(sector.checkOpeningCoverage, false);
  const employee = (detail) => save('employee', { category: 'Equipe', active: true, sectorId: sector.id, ...detail });
  const always = await employee({ name: 'Pessoa A', sundayRule: 'always', cpf: '123.456.789-00' });
  const alternate = await employee({ name: 'Pessoa B', sundayRule: 'alternate', sundayAnchor: '2026-12-13' });
  const never = await employee({ name: 'Pessoa C', sundayRule: 'never' });
  const flexible = await employee({ name: 'Pessoa D', sundayRule: 'any' });
  const future = await employee({ name: 'Pessoa E', employmentDate: '2026-12-18' });
  await employee({ name: 'Pessoa F', active: false });
  await assert.rejects(() => employee({ name: 'Setor inválido', sectorId: otherSector.id }), /nesta empresa/);
  await assert.rejects(() => employee({ name: 'Referência inválida', sundayRule: 'alternate', sundayAnchor: week }), /domingo/);
  await assert.rejects(() => employee({ name: 'CPF duplicado', cpf: always.cpf }), { code: '23505' });
  assert.equal(always.cpf, '12345678900');
  assert.equal((await list()).employees.length, 6);

  const draft = await load();
  assert.equal(draft.weeklyMinutes, 2520);
  assert.equal(draft.workingDays, 6);
  assert.equal(draft.modelId, firstModel.id);
  assert.equal(draft.modelVersion, firstModel._version);
  assert.equal(draft._version, null);
  assert.match(draft.draftVersion, /^[0-9a-f]{64}$/);
  assert.equal(draft.entries.length, 5);
  assert(!JSON.stringify(draft).includes(always.cpf));
  assert.equal(rowFor(draft, always).days[6].status, 'work');
  assert.equal(rowFor(draft, alternate).days[6].status, 'work');
  assert.equal(rowFor(draft, never).days[6].status, 'off');
  assert.equal(rowFor(draft, flexible).days[6].status, 'off');
  assert(rowFor(draft, future).days.every(day => day.status === 'unavailable'));
  for (const row of draft.entries.filter(item => item.employeeId !== future.id)) {
    assert.equal(row.days.length, 7);
    assert.equal(row.days[0].status, 'work');
    assert.equal(row.days[5].status, 'work');
    assert.equal(row.weeklyMinutes, 2520);
    assert(row.days.some(day => day.status === 'off'));
  }
  const recurringDraft = await load(nextWeek);
  assert.equal(rowFor(recurringDraft, alternate).days[6].status, 'off');
  assert.equal(rowFor(recurringDraft, always).days[6].status, 'work');
  assert.equal([flexible, future].filter(person => rowFor(recurringDraft, person).days[6].status === 'work').length, 1);
  assert.equal(rowFor(recurringDraft, future).days[0].status, 'unavailable');
  assert.equal(rowFor(recurringDraft, future).days[4].status, 'work');

  const prohibited = structuredClone(draft.entries);
  rowFor({ entries: prohibited }, always).days[0].status = 'off';
  await assert.rejects(() => saveWeek(draft, prohibited), /sem folga/);
  const outOfHours = structuredClone(draft.entries);
  rowFor({ entries: outOfHours }, always).days[0].start = '06:00';
  await assert.rejects(() => saveWeek(draft, outOfHours), /funcionamento/);
  await assert.rejects(() => saveWeek(draft, draft.entries.slice(1)), { code: '40001' });
  const saved = await saveWeek(draft);
  assert.equal(saved._version, 1);
  assert.equal(saved.draftVersion, null);
  assert.deepEqual(saved.entries, draft.entries);
  assert.deepEqual(await load(), saved);
  await assert.rejects(() => saveWeek(draft), { code: '40001' });

  const priorActiveAbsence = { employeeId: always.id, kind: 'medical', startDate: '2026-12-06',
    endDate: week, active: true };
  const priorAbsence = await saveAbsence(priorActiveAbsence);
  assert.equal(priorAbsence.employeeName, always.name);
  await assert.rejects(() => saveAbsence({ ...priorActiveAbsence, employeeId: otherStaff.id }), /nesta empresa/);
  await assert.rejects(() => saveAbsence({ ...priorActiveAbsence, startDate: '2026-12-08' }), /posterior/);
  await assert.rejects(() => saveAbsence({ ...priorActiveAbsence, startDate: week }), /afastamento ativo/);
  await assert.rejects(() => saveAbsence({ ...priorAbsence, active: false }, 0), { code: '40001' });
  assert.deepEqual(await listAbsences(week, week), [priorAbsence]);
  assert.deepEqual(await listAbsences('2026-12-08', null), []);
  await assert.rejects(() => listAbsences(week, '2026-12-06'), /período/);
  await assert.rejects(() => db.query('select employee_id from public.staff_absences'), { code: '42501' });
  let conflictedWeek = await load();
  assert.equal(conflictedWeek._version, saved._version);
  assert.deepEqual(conflictedWeek.entries, saved.entries);
  assert(conflictedWeek.issues.some(issue => issue.includes('durante um afastamento')));
  const attemptedConflict = structuredClone(conflictedWeek.entries);
  rowFor({ entries: attemptedConflict }, always).days[0].breakMinutes += 1;
  await assert.rejects(() => saveWeek(conflictedWeek, attemptedConflict), /deve ficar indisponível/);
  const unrelatedEdit = structuredClone(conflictedWeek.entries);
  rowFor({ entries: unrelatedEdit }, never).days[1].breakMinutes += 1;
  const savedDespiteConflict = await saveWeek(conflictedWeek, unrelatedEdit);
  assert.equal(savedDespiteConflict._version, 2);
  assert(savedDespiteConflict.issues.some(issue => issue.includes('durante um afastamento')));
  const reflectAbsence = structuredClone(savedDespiteConflict.entries);
  rowFor({ entries: reflectAbsence }, always).days[0].status = 'unavailable';
  const vacationAwareSaved = await saveWeek(savedDespiteConflict, reflectAbsence);
  assert.equal(vacationAwareSaved._version, 3);
  assert.equal(rowFor(vacationAwareSaved, always).days[0].workedMinutes, 0);
  assert(!vacationAwareSaved.issues.some(issue => issue.includes('durante um afastamento')));
  const formerAbsence = await saveAbsence({ ...priorAbsence, active: false }, priorAbsence._version);
  assert.equal(formerAbsence.active, false);
  assert.equal((await listAbsences(week, week))[0]._version, 2);
  assert.equal(rowFor(await load(), always).days[0].status, 'unavailable');

  const futureAbsence = await saveAbsence({ employeeId: always.id, kind: 'vacation',
    startDate: '2026-12-19', endDate: '2026-12-20' });
  const updatedDraft = await load(nextWeek);
  const unavailableDays = rowFor(updatedDraft, always).days;
  assert.equal(unavailableDays[5].status, 'unavailable');
  assert.equal(unavailableDays[6].status, 'unavailable');
  assert.equal(unavailableDays[5].workedMinutes, 0);
  assert.equal(unavailableDays[6].start, null);
  assert.equal(updatedDraft.entries.filter(entry => entry.days[6].status === 'work').length, 2);
  assert(!updatedDraft.issues.some(issue => issue.includes('mínimo de 2')));
  assert(!JSON.stringify(updatedDraft).includes(futureAbsence.id));
  assert.notEqual(updatedDraft.draftVersion, recurringDraft.draftVersion);
  await assert.rejects(() => saveWeek(recurringDraft), { code: '40001' });
  const alteredAbsence = structuredClone(updatedDraft.entries);
  Object.assign(rowFor({ entries: alteredAbsence }, always).days[6],
    { status: 'work', start: '08:00', end: '12:00', breakMinutes: 0 });
  await assert.rejects(() => saveWeek(updatedDraft, alteredAbsence), /deve ficar indisponível/);
  const updatedSector = await save('sector', { ...sector, name: 'Caixa e atendimento' }, sector._version);
  await assert.rejects(() => saveWeek(updatedDraft), { code: '40001' });
  const currentDraft = await load(nextWeek);
  const changedFlexible = await save('employee', { ...flexible, name: 'Pessoa D atualizada' }, flexible._version);
  await assert.rejects(() => saveWeek(currentDraft), { code: '40001' });
  assert.equal((await load(nextWeek)).entries.find(entry => entry.employeeId === changedFlexible.id).employeeName,
    changedFlexible.name);
  await assert.rejects(() => save('model', { ...secondModel, active: true }, secondModel._version), { code: '40001' });
  const activated = await save('model', { ...secondModel, active: true,
    activeModelId: firstModel.id, activeModelVersion: firstModel._version }, secondModel._version);
  const current = await list();
  assert.equal(current.models.filter(model => model.active).length, 1);
  assert.equal(current.models.find(model => model.id === firstModel.id)._version, firstModel._version + 1);
  assert.equal(current.settings.id, activated.id);
  assert.equal((await load(nextWeek)).weeklyMinutes, 2400);
  assert.deepEqual(await load(), vacationAwareSaved);
  await assert.rejects(() => rpc('sp_staff_week_save', company, nextWeek, draft.entries, null,
    firstModel.id, firstModel._version, draft.draftVersion), { code: '40001' });
  await assert.rejects(() => save('employee', { ...always, active: false }, 0), { code: '40001' });
  await save('employee', { ...always, active: false }, always._version);
  assert(!rowFor(await load(nextWeek), always));
  const editedDays = structuredClone(vacationAwareSaved.entries);
  rowFor({ entries: editedDays }, always).days[0].status = 'unassigned';
  const edited = await saveWeek(vacationAwareSaved, editedDays);
  assert.equal(edited._version, 4);
  assert.equal(edited.weeklyMinutes, 2520);
  assert.equal(rowFor(edited, always).days[0].workedMinutes, 0);
  assert(edited.issues.some(issue => issue.includes('sem escala definida')));

  const exchange = structuredClone(edited.entries);
  const firstSlot = rowFor({ entries: exchange }, never).days[1];
  const secondSlot = rowFor({ entries: exchange }, flexible).days[2];
  const originalFirst = { ...firstSlot };
  const originalSecond = { ...secondSlot };
  Object.assign(firstSlot,originalSecond,{ date: originalFirst.date });
  Object.assign(secondSlot,originalFirst,{ date: originalSecond.date });
  const invalidExchange = structuredClone(exchange);
  rowFor({ entries: invalidExchange }, flexible).days[2].start = '06:00';
  await assert.rejects(() => saveWeek(edited, invalidExchange), /fora do horário/);
  assert.deepEqual(await load(), edited);
  const exchanged = await saveWeek(edited, exchange);
  assert.equal(exchanged._version, edited._version + 1);
  assert.equal(rowFor(exchanged, never).days[1].workedMinutes, originalSecond.workedMinutes);
  assert.equal(rowFor(exchanged, flexible).days[2].workedMinutes, originalFirst.workedMinutes);
  assert.equal(rowFor(exchanged, never).days[1].date, originalFirst.date);
  assert.equal(rowFor(exchanged, flexible).days[2].date, originalSecond.date);

  const mutationId = 'b3cbe8f1-6af8-4f59-986d-bd7c13066e9c';
  await db.query("select set_config('request.headers',$1,false)", [JSON.stringify({ 'x-sp-mutation-id': mutationId.toUpperCase() })]);
  await save('model', { ...activated, active: false }, activated._version);
  assert.equal((await load(nextWeek)).modelId, null);
  assert.deepEqual(await load(), exchanged);

  const readSignal = async () => (await db.query("select revision,mutation_id from public.resource_changes where company_id=$1 and resource='staff'",
    [company])).rows[0];
  const previousSignal = await readSignal();
  assert(Number(previousSignal.revision) >= 15);
  assert.equal(previousSignal.mutation_id, mutationId);
  await db.query("select set_config('request.headers',$1,false)", ['malformed']);
  await save('sector', { ...updatedSector, name: 'Caixas' }, updatedSector._version);
  const currentSignal = await readSignal();
  assert.equal(Number(currentSignal.revision), Number(previousSignal.revision) + 1);
  assert.equal(currentSignal.mutation_id, null);

  const fiveDayModel = await save('model', { name: 'Nova 5x2', active: true, ...legacyModelFields });
  assert.equal(fiveDayModel.workingDays, 5);
  await assert.rejects(() => save('model', { name: 'Incorreta', workingDays: 4, ...legacyModelFields }), /cinco ou seis/);
  const fiveDayWeek = await load('2026-12-21');
  assert.equal(fiveDayWeek.workingDays, 5);
  assert.equal(fiveDayWeek.weeklyMinutes, 2520);
  assert.equal(fiveDayWeek.issues.length, 0);
  for (const entry of fiveDayWeek.entries) {
    assert.equal(entry.days.filter(day => day.status === 'work').length, 5);
    assert.equal(entry.days.filter(day => day.status === 'off').length, 2);
    assert.equal(entry.days[0].status, 'work');
    assert.equal(entry.days[5].status, 'work');
    assert.equal(entry.weeklyMinutes, 2520);
  }
  assert.equal(rowFor(fiveDayWeek, alternate).days[6].status, 'work');
  assert.equal(rowFor(fiveDayWeek, never).days[6].status, 'off');
  const irregular = structuredClone(fiveDayWeek.entries);
  const flexibleOff = rowFor({ entries: irregular }, flexible).days.find((day, index) =>
    index > 0 && index < 5 && day.status === 'off');
  Object.assign(flexibleOff, { status: 'work', start: '07:00', end: '15:00', breakMinutes: 60 });
  const savedIrregularWeek = await saveWeek(fiveDayWeek, irregular);
  assert(savedIrregularWeek.issues.some(issue => issue.includes('o modelo prevê 5')));
  assert.equal((await load()).workingDays, 6);

  const affectedDate = '2026-12-28';
  const previewBeforeCoverage = await load(affectedDate);
  const currentSector = (await list()).sectors.find(item => item.id === sector.id);
  await assert.rejects(() => save('sector', { ...currentSector, checkOpeningCoverage: 'yes' }, currentSector._version),
    /verificação de cobertura/);
  const coverageSector = await save('sector',
    { ...currentSector, checkOpeningCoverage: true }, currentSector._version);
  assert.equal(coverageSector.checkOpeningCoverage, true);
  await assert.rejects(() => saveWeek(previewBeforeCoverage), { code: '40001' });
  assert.deepEqual(await load(fiveDayWeek.week), savedIrregularWeek);
  const coverageDraft = await load(affectedDate);
  const gaps = structuredClone(coverageDraft.entries);
  for (const employee of gaps) Object.assign(employee.days[0], { start: '08:00', end: '17:00', breakMinutes: 60 });
  const savedWithGaps = await saveWeek(coverageDraft, gaps);
  assert(savedWithGaps.issues.includes(`Caixas tem período sem cobertura em ${affectedDate} de 07:00 a 08:00.`));
  assert(savedWithGaps.issues.includes(`Caixas tem período sem cobertura em ${affectedDate} de 17:00 a 19:00.`));
  const { checkOpeningCoverage, ...sectorWithoutFlag } = coverageSector;
  const renamedSector = await save('sector', { ...sectorWithoutFlag, name: 'Caixas e atendimento' }, coverageSector._version);
  assert.equal(renamedSector.checkOpeningCoverage, checkOpeningCoverage);

  await changeRole('authenticated', member);
  assert.equal((await db.query("select count(*)::int n from public.resource_changes where resource='staff'")).rows[0].n, 0);
  await changeRole(null);
  const shift = (start, end) => ({ sectorId: 'coverage-example', days: [{ status: 'work', start, end }] });
  const coverageExample = (await db.query('select sp_private.staff_opening_coverage_issues($1,$2,$3,$4) issues', [
    week, [shift('07:00', '11:00'), shift('10:00', '13:00'), shift('14:00', '17:00')],
    [{ id: 'coverage-example', name: 'Setor de exemplo', checkOpeningCoverage: true }],
    { openingHours: { 1: { open: '07:00', close: '19:00' } } },
  ])).rows[0].issues;
  assert.deepEqual(coverageExample, [
    `Setor de exemplo tem período sem cobertura em ${week} de 13:00 a 14:00.`,
    `Setor de exemplo tem período sem cobertura em ${week} de 17:00 a 19:00.`,
  ]);
  const { n } = (await db.query("select count(*)::int n from public.audit_log where resource like 'staff_%'")).rows[0];
  assert(n >= 16);
  const tableFlags = await db.query(`select c.relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relkind='r' and c.relname like 'staff_%'`);
  assert.equal(tableFlags.rows.length, 5);
  assert(tableFlags.rows.every(row => row.relrowsecurity));
  console.log('PASS: staff RLS, tenant/role isolation, versions, model snapshots, stale draft protection, 5x2 and 6x1 scheduling, absences, opening coverage, atomic shift exchanges, staff audit and Realtime.');
} finally {
  await db.close();
}
