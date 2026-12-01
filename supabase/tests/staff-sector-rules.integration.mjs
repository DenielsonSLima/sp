import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
const owner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const member = '33333333-3333-4333-8333-333333333333';
const rpc = async (name, args = []) => (await db.query(
  `select public.${name}(${args.map((_, i) => '$' + (i + 1)).join(',')}) result`, args,
)).rows[0].result;
async function identity(uid, role) {
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [uid]);
  await db.exec(`set role ${role}`);
}
try {
  await db.exec(`create role anon; create role authenticated; create schema auth; create schema storage;
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb);
    alter table storage.objects enable row level security;
    grant usage on schema storage to authenticated,anon;
    grant select,insert,update,delete on storage.objects to authenticated;
    create publication supabase_realtime;
    create table auth.users(id uuid primary key,email text);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    grant usage on schema auth to authenticated,anon;
    grant execute on function auth.uid() to authenticated,anon;`);
  for (const path of ['schema.sql','catalog-schema.sql',
    'migrations/20261031031813_optimize_product_media_rpc.sql',
    'migrations/20261031032723_product_photo_storage.sql',
    'migrations/20261031043008_product_server_pagination.sql',
    'migrations/20261031050550_quote_header_creation.sql',
    'migrations/20261031054608_partner_company_details.sql',
    'migrations/20261102040347_resource_summary_pages.sql',
    'migrations/20261102040438_metadata_and_realtime_mutation.sql',
    'migrations/20261104012757_price_table_promotions.sql',
    'migrations/20261201193000_staff_schedules.sql',
    'migrations/20261201195500_staff_sector_rules.sql',
    'migrations/20261201200000_staff_roster_preview.sql']) {
    await db.exec(readFileSync(new URL('../' + path, import.meta.url), 'utf8'));
  }
  await db.query('insert into auth.users values($1,$4),($2,$5),($3,$6)', [owner, other, member, 'owner@ex.test', 'other@ex.test', 'member@ex.test']);
  const company = (await db.query("select sp_private.bootstrap_company('owner@ex.test','Loja A') id")).rows[0].id;
  const another = (await db.query("select sp_private.bootstrap_company('other@ex.test','Loja B') id")).rows[0].id;
  await identity(owner, 'authenticated');
  assert.ok((await rpc('sp_context')).companies[0].modules.includes('escala'));
  const save = (resource, value, version = null) => rpc('sp_save', [company, resource, value, version]);
  const get = (resource, id, companyId = company) => rpc('sp_get', [companyId, resource, id]);
  const list = (resource, companyId = company) => rpc('sp_list', [companyId, resource]);
  const calculate = (kind, input = {}, companyId = company) => rpc('sp_calculate',[companyId,kind,input]);
  const week = '2026-12-07';
  assert.deepEqual((await calculate('staff_schedule_preview',{week})).assignments, []);
  const base = (await calculate('staff_schedule_preview',{week})).rules.common;
  assert.deepEqual(base, {
    weekdayOpen:420,weekdayClose:1140,sundayOpen:420,sundayClose:780,weeklyMinutes:2520,blockedDays:[0,5],minimum:1,
  });
  let settings = await save('staff_settings',{id:'main',common:base,sectors:{Padaria:{weekdayOpen:390,sundayClose:810,minimum:2}, Entregas:{weeklyMinutes:2400}}});
  assert.equal(settings._version,1);
  await assert.rejects(() => save('staff_settings',{id:'main',common:{...base,blockedDays:[0,1,2,3,4,5]}},settings._version),/dois dias/);
  const cash = [];
  for (const name of ['Ana','Bruno','Camila','Diego']) {
    cash.push(await save('employees',{name,sector:'Caixa',job:'Operador',...(name==='Ana'?{cpf:'123.456.789-09',signedOn:'2025-10-01'}:{})}));
  }
  await save('employees',{name:'Lara',sector:'Padaria'});
  await save('employees',{name:'Nina',sector:'Entregas'});
  await assert.rejects(() => save('employees',{name:'CPF inválido',sector:'Caixa',cpf:'1234'}),/11 dígitos/);
  await assert.rejects(() => save('employees',{name:'Data inválida',sector:'Caixa',signedOn:'2026-02-31'}),/inválida/);
  const ana = cash[0];
  assert.equal(ana.cpf,undefined);
  assert.equal((await get('employees',ana.id)).signedOn,undefined);
  assert.deepEqual(await calculate('staff_employee_details',{id:ana.id}),{cpf:'12345678909',signedOn:'2025-10-01'});
  await assert.rejects(() => calculate('staff_employee_details',{id:ana.id},another),/administração/);
  assert.equal(await get('staff_schedules',week),null);
  const draft = await calculate('staff_schedule_preview',{week});
  assert.equal(await get('staff_schedules',week),null,'A preview must not persist');
  assert.equal(draft.assignments.length,6);
  assert.ok(draft.assignments.every(({days,daysOff,minutes,expectedMinutes}) =>
    daysOff===2 && days[0] && days[5] && minutes===expectedMinutes));
  assert.ok(draft.assignments.filter(x=>x.sector==='Caixa').every(x=>x.minutes===2520));
  assert.ok(draft.assignments.filter(x=>x.sector==='Caixa').every(x=>!x.days[6] || x.days[6].end<=780));
  assert.equal(draft.rules.sectors.Padaria.sundayClose,810);
  assert.ok(draft.assignments.find(x=>x.sector==='Padaria').days[6].end<=810);
  assert.ok(draft.assignments.some(x=>x.sector==='Caixa'&&x.days[6]?.end===780));
  await assert.rejects(() => save('staff_schedules',{id:week,assignments:draft.assignments,rulesVersion:999}),/regras mudaram/);
  assert.ok(draft.alerts.some(x=>x.sector==='Padaria' && x.minimum===2));
  const assignments = draft.assignments.map(({employeeId,days})=>({employeeId,days}));
  const saved = await save('staff_schedules',{id:week,assignments,rulesVersion:draft.rules._version});
  assert.equal(saved._version,1);
  const broken = structuredClone(assignments);
  broken[0].days[0] = null;
  await assert.rejects(() => save('staff_schedules',{id:week,assignments:broken},saved._version),/não permite folga/);
  broken[0].days[0] = {start:100,end:600,breakStart:null,breakEnd:null};
  await assert.rejects(() => save('staff_schedules',{id:week,assignments:broken},saved._version),/horário de funcionamento/);
  settings = await save('staff_settings',{id:'main',common:{...base,weeklyMinutes:2460},sectors:{}},settings._version);
  assert.equal(settings._version,2);
  const candidate = await save('employees',{name:'Ricardo',sector:'Caixa'});
  const rosterPreview = await calculate('staff_schedule_preview',{week});
  const suggested = rosterPreview.assignments.find(row => row.employeeId === candidate.id);
  assert.equal(suggested.expectedMinutes,2520,'Saved week uses the frozen policy for new people.');
  assert.ok(suggested.days[0] && suggested.days[5]);
  const changedRoster = [...assignments.filter(row=>row.employeeId!==ana.id),{employeeId:candidate.id,days:suggested.days}];
  const updated = await save('staff_schedules',{id:week,assignments:changedRoster},saved._version);
  assert.ok(updated.assignments.some(row=>row.employeeId===candidate.id));
  assert.ok(!updated.assignments.some(row=>row.employeeId===ana.id));
  assert.ok((await list('employees')).find(row=>row.id===ana.id).active);
  const empty = await save('staff_schedules',{id:week,assignments:[]},updated._version);
  assert.equal(empty.assignments.length,0);
  assert.ok(empty.alerts.some(row=>row.sector==='Caixa' && row.day===0 && row.from===420 && row.to===1140));
  assert.equal(updated.rules.common.weeklyMinutes,2520,'Earlier week retains its rules.');
  assert.equal((await calculate('staff_schedule_preview',{week:'2026-12-14'})).rules.common.weeklyMinutes,2460);
  await db.exec('reset role');
  await db.query("update public.profiles set data=data||jsonb_build_object('modules','[\"escala\"]'::jsonb) where company_id=$1 and id='operator'",[company]);
  await db.query("insert into public.memberships(company_id,user_id,profile_id) values ($1,$2,'operator')", [company, member]);
  await identity(member,'authenticated');
  assert.ok((await list('employees')).every(x=>!Object.hasOwn(x,'cpf')&&!Object.hasOwn(x,'signedOn')));
  await assert.rejects(() => calculate('staff_employee_details',{id:ana.id}),/administração/);
  await assert.rejects(() => save('employees',{...ana,cpf:'98765432100'},ana._version),/administração/);
  await assert.rejects(() => db.query('select * from sp_private.staff_employee_details'),/permission denied/);
  await assert.rejects(() => calculate('staff_schedule_preview',{week},another),/não autorizado/);
  await identity(owner,'authenticated');
  assert.equal((await calculate('staff_employee_details',{id:ana.id})).cpf,'12345678909');
  assert.equal((await calculate('staff_schedule_preview',{week,id:ana.id})).assignments[0].cpf,undefined);
  console.log('Regras por setor, domingo, carga 42h, dias sem folga, ajustes, snapshot, permissões e dados pessoais: OK.');
} finally {
  await db.close();
}
