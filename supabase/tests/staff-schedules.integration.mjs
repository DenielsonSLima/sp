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
    'migrations/20261201193000_staff_schedules.sql']) {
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
  await assert.rejects(() => save('employees', { name: '  ', sector: 'Caixa' }), /Informe um nome/);
  await assert.rejects(() => save('employees', { name: 'Ana', sector: 'Inexistente' }), /setor válido/);
  const workers = await Promise.all(['Ana','Bruno','Camila','Diego'].map(name => save('employees', { name, sector: 'Caixa', active: true })));
  const ana = workers[0];
  const changed = await save('employees', { ...ana, job: 'Operadora' }, ana._version);
  await assert.rejects(() => save('employees', { ...ana, job: 'Outro' }, ana._version), /alterado em outra sessão/);
  assert.equal(changed._version, 2);
  const week = '2026-12-07';
  assert.equal(await get('staff_schedules', week), null);
  await assert.rejects(() => save('staff_schedules', { id: '2026-12-08', generate: true }), /segunda-feira/);
  const emptyWorker = await identity(other, 'authenticated').then(() => rpc('sp_save', [another,'employees',{ name:'Outra pessoa', sector:'Caixa' },null]));
  await identity(owner, 'authenticated');
  await assert.rejects(() => save('staff_schedules', { id: week, assignments: [{ employeeId: emptyWorker.id, days: Array(7).fill('off') }] }), /não encontrado/);
  const generated = await save('staff_schedules', { id: week, generate: true });
  assert.equal(generated.assignments.length, 4);
  assert.ok(generated.assignments.every(({ days }) => days.filter(day => day === 'off').length === 2));
  assert.deepEqual(generated.alerts, []);
  await assert.rejects(() => save('staff_schedules', { id: week, generate: true }, generated._version), /Já existe/);
  const adjusted = structuredClone(generated.assignments);
  adjusted.find(row => row.days[0] === 'open').days[0] = 'off';
  const updated = await save('staff_schedules', { id: week, assignments: adjusted }, generated._version);
  assert.deepEqual(updated.alerts[0], { sector:'Caixa', day:0, from:420, to:540, staffed:0, minimum:1 });
  assert.equal((await get('staff_schedules', week))._version, 2);
  await assert.rejects(() => save('staff_schedules', { id: week, assignments: adjusted }, generated._version), /alterado em outra sessão/);
  await assert.rejects(() => save('staff_schedules', { id: week, assignments: adjusted, minimums: { Caixa: 21 } }, updated._version), /entre 0 e 20/);
  const configured = await save('staff_schedules', { id: week, assignments: adjusted, minimums: { Padaria: 1 } }, updated._version);
  assert.ok(configured.alerts.some(a => a.sector === 'Padaria' && a.from === 420 && a.to === 1140));
  const signal = await db.query("select resource,revision from public.resource_changes where resource in ('employees','staff_schedules')");
  assert.ok(signal.rows.some(row => row.resource === 'staff_schedules' && row.revision === 3));
  await assert.rejects(() => list('employees', another), /não autorizado/);
  await assert.rejects(() => db.query('select * from public.employees'), /permission denied/);

  await db.exec('reset role');
  await db.query("insert into public.memberships(company_id,user_id,profile_id) values ($1,$2,'operator')", [company, member]);
  await identity(member, 'authenticated');
  await assert.rejects(() => list('employees'), /não autorizado/);
  await identity(owner, 'authenticated');
  const profile = await get('profiles', 'operator');
  await save('profiles', { ...profile, modules: [...profile.modules, 'escala'] }, profile._version);
  await identity(member, 'authenticated');
  assert.equal((await list('employees')).length, 4);
  assert.equal((await get('staff_schedules', week)).id, week);
  await identity('', 'anon');
  await assert.rejects(() => list('employees'), /permission denied/);
  console.log('Cadastro, escala 5×2, cobertura por intervalo, isolamento, perfil, Realtime e versões: OK.');
} finally {
  await db.close();
}
