begin;

create or replace function sp_private.module_for(resource text) returns text language sql immutable set search_path='' as $$
 select case when resource in ('units','partners','products','product_categories','brand_assets','brand_categories','poster_templates','butcher_models') then 'cadastros'
 when resource in ('profiles','user_access','company_settings','watermarks','headers') then 'configuracoes'
 when resource='quotes' then 'cotacao' when resource='hortifruti_receipts' then 'hortifruti'
 when resource='butcher_receipts' then 'acougue' when resource='supplier_returns' then 'devolucoes'
 when resource='campaigns' then 'promocoes' when resource='price_tables' then 'tabela-precos'
 when resource in ('employees','staff_schedules') then 'escala' when resource='calendar_events' then 'calendario' when resource in ('flyers','flyer_templates','flyer_assets') then 'encartes' when resource='home_notices' then 'inicio' end
$$;

create or replace function sp_private.assert_resource(resource text) returns void language plpgsql immutable set search_path='' as $$ begin
 if resource is null or not resource=any(array['units','partners','products','profiles','company_settings','watermarks','headers','brand_assets','brand_categories','poster_templates','butcher_models','quotes','hortifruti_receipts','butcher_receipts','supplier_returns','campaigns','price_tables','calendar_events','flyers','home_notices','user_access','product_categories','flyer_templates','flyer_assets','employees','staff_schedules']) then raise exception 'Recurso inválido.';end if;
end $$;

create or replace function sp_private.context() returns jsonb language plpgsql stable security definer set search_path='' as $$ declare companies jsonb;begin
 if auth.uid() is null then raise exception 'Entre na sua conta para continuar.' using errcode='42501';end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'role',m.role,'profileId',m.profile_id,'modules',case when m.role in ('owner','admin') then '["inicio","cadastros","cotacao","hortifruti","acougue","devolucoes","encartes","promocoes","tabela-precos","calendario","escala","configuracoes"]'::jsonb else coalesce(p.data->'modules','[]'::jsonb) end) order by c.created_at),'[]') into companies
 from public.memberships m join public.companies c on c.id=m.company_id left join public.profiles p on p.company_id=m.company_id and p.id=m.profile_id where m.user_id=auth.uid() and m.active;
 return jsonb_build_object('user',jsonb_build_object('id',auth.uid(),'email',(select email from auth.users where id=auth.uid())),'companies',companies,'companyId',companies#>>'{0,id}');
end $$;

do $tables$
declare resource text;
begin
  foreach resource in array array['employees', 'staff_schedules'] loop
    execute format('create table public.%I (
      company_id uuid not null references public.companies(id),
      id text not null check (id ~ ''^[A-Za-z0-9_-]{1,100}$'' and id not in (''__proto__'',''constructor'',''prototype'')),
      data jsonb not null check (jsonb_typeof(data) = ''object''),
      version bigint not null default 1 check (version > 0),
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      primary key(company_id, id))', resource);
    execute format('alter table public.%I enable row level security', resource);
    execute format('revoke all on public.%I from public, anon, authenticated', resource);
    execute format('create trigger signal_resource_change after insert or update or delete on public.%I
      for each row execute function sp_private.track_resource_change()', resource);
  end loop;
end
$tables$;

create function sp_private.staff_sector(sector text) returns boolean
  language sql immutable set search_path='' as $$
  select coalesce(sector in ('Caixa','Padaria','Açougue','Entregas','Reposição','Hortifruti','Outros'),false)
$$;

create function sp_private.staff_schedule(company uuid, input jsonb, previous jsonb) returns jsonb
  language plpgsql security invoker set search_path='' as $$
declare
  week_id text := input->>'id';
  assignments jsonb := input->'assignments';
  limits jsonb := coalesce(input->'minimums','{}');
  normalized jsonb := '[]';
  notices jsonb;
  entry jsonb;
  worker jsonb;
  k text;
  v jsonb;
begin
  if not sp_private.valid_date(week_id) or extract(isodow from week_id::date) <> 1 then
    raise exception 'Selecione uma segunda-feira válida.';
  end if;
  if octet_length(input::text) > 262144 or jsonb_typeof(limits) is distinct from 'object' then
    raise exception 'A escala ou seus limites são inválidos.';
  end if;
  for k,v in select * from jsonb_each(limits) loop
    if not sp_private.staff_sector(k) or jsonb_typeof(v) <> 'number' or v::text !~ '^(0|[1-9]|1[0-9]|20)$' then
      raise exception 'Informe um mínimo inteiro entre 0 e 20 por setor.';
    end if;
  end loop;
  if input->'generate' = 'true'::jsonb then
    if previous is not null then raise exception 'Já existe um rascunho salvo para esta semana.'; end if;
    with roster as (
      select id, data->>'sector' sector,
        row_number() over(partition by data->>'sector' order by lower(data->>'name'),id) as pos,
        count(*) over(partition by data->>'sector') as size
      from public.employees where company_id=company and data->'active'='true'::jsonb
    ), days as (
      select id, sector, d,
        (d+7-((pos-1)*7/size)::integer)%7 >= 2 as working
      from roster cross join generate_series(0,6) d
    ), shifts as (
      select id, d, case when not working then 'off'
        when count(*) filter(where working) over (partition by sector,d order by id)=1 then 'open'
        when count(*) filter(where working) over (partition by sector,d order by id)=count(*) filter(where working) over(partition by sector,d) then 'close'
        else 'middle' end as code
      from days
    )
    select coalesce(jsonb_agg(jsonb_build_object('employeeId',id,'days',codes) order by id),'[]') into assignments
    from (select id,jsonb_agg(code order by d) codes from shifts group by id) rows;
  end if;
  if jsonb_typeof(assignments) is distinct from 'array' then
    raise exception 'Informe os turnos da semana.';
  end if;
  if jsonb_array_length(assignments) not between 1 and 400 then
    raise exception 'A escala precisa ter de 1 a 400 funcionários.';
  end if;
  if (select count(distinct row->>'employeeId') from jsonb_array_elements(assignments) row) <> jsonb_array_length(assignments) then
    raise exception 'Há funcionários repetidos ou inválidos na escala.';
  end if;
  for entry in select * from jsonb_array_elements(assignments) loop
    if jsonb_typeof(entry->'days') is distinct from 'array' then
      raise exception 'Informe os sete dias para cada funcionário.';
    end if;
    if jsonb_array_length(entry->'days') <> 7 or exists (
      select 1 from jsonb_array_elements(entry->'days') as items(code)
      where code not in ('"open"','"middle"','"close"','"off"','"unset"')
    ) then raise exception 'Informe os sete dias com turnos válidos.'; end if;
    select old_row into worker from jsonb_array_elements(coalesce(previous->'assignments','[]')) old_row
      where old_row->>'employeeId'=entry->>'employeeId';
    if not found then
      select data into worker from public.employees
      where company_id=company and id=entry->>'employeeId' and data->'active'='true'::jsonb;
    end if;
    if worker is null then
      raise exception 'Funcionário não encontrado na empresa ou não está ativo.';
    end if;
    normalized := normalized || jsonb_build_array(jsonb_build_object(
      'employeeId',entry->>'employeeId','name',worker->>'name','sector',worker->>'sector','days',entry->'days'));
  end loop;
  with sectors as (
    select distinct row->>'sector' as name from jsonb_array_elements(normalized) row
    union select jsonb_object_keys(limits)
  ), worked as (
    select staff->>'sector' sector, ordinality::integer - 1 as day, code
    from jsonb_array_elements(normalized) staff
    cross join lateral jsonb_array_elements_text(staff->'days') with ordinality d(code, ordinality)
    where code in ('open','middle','close')
  ), segments(start_min,end_min) as (
    values (420,540),(540,660),(660,690),(690,750),(750,780),(780,840),(840,900),(900,1020),(1020,1140)
  ), coverage as (
    select s.name sector,d.day,start_min,end_min,coalesce((limits->>s.name)::integer,1) as target,
      (select count(*) from worked w where w.day=d.day and w.sector=s.name and (
        (w.code='open' and start_min<900 and start_min not between 690 and 749)
        or (w.code='middle' and start_min>=540 and start_min<1020 and start_min not between 780 and 839)
        or (w.code='close' and start_min>=660 and start_min not between 840 and 899))) as staffed
    from sectors s cross join generate_series(0,6) d(day) cross join segments
  ), gaps as (
    select *, start_min-lag(end_min,1,start_min-1) over(partition by sector,day,target,staffed order by start_min) as boundary
    from coverage where staffed<target
  ), grouped as (
    select *,sum(case when boundary=0 then 0 else 1 end)
      over(partition by sector,day,target,staffed order by start_min) as segment from gaps
  )
  select coalesce(jsonb_agg(jsonb_build_object('sector',sector,'day',day,'from',start_min,'to',end_min,
    'staffed',staffed,'minimum',target) order by day,sector,start_min),'[]') into notices
  from (select sector,day,staffed,target,min(start_min) start_min,max(end_min) end_min
    from grouped group by sector,day,staffed,target,segment) summary;
  return jsonb_build_object('assignments',normalized,'alerts',notices,'minimums',limits);
end
$$;

create function sp_private.validate_staff_employee(input jsonb) returns jsonb
  language plpgsql immutable set search_path='' as $$
declare
  n text := btrim(coalesce(input->>'name',''));
  job text := btrim(coalesce(input->>'job',''));
  sector text := input->>'sector';
  active jsonb := coalesce(input->'active','true');
begin
  if jsonb_typeof(input->'name') is distinct from 'string' or length(n) not between 1 and 100
    or length(job)>80 or not sp_private.staff_sector(sector) or jsonb_typeof(active)<>'boolean' then
    raise exception 'Informe um nome de até 100 caracteres, setor válido e função de até 80 caracteres.';
  end if;
  return jsonb_build_object('name',n,'job',job,'sector',sector,'active',active);
end
$$;

-- Extend the current validator without dropping validations from preceding migrations.
do $patch$
declare
  src text := pg_get_functiondef('sp_private.validate_record(uuid,text,jsonb,jsonb)'::regprocedure);
  guard text := 'perform sp_private.require_access(company,resource,true);';
  allowed text := '''calendario'',''configuracoes''';
begin
  if strpos(src,guard)=0 or strpos(src,allowed)=0 then
    raise exception 'O contrato do validador mudou; revise esta migration.';
  end if;
  src := replace(src,guard,guard || '
  if resource = ''employees'' then return sp_private.validate_staff_employee(input); end if;
  if resource = ''staff_schedules'' then return sp_private.staff_schedule(company,input,old); end if;');
  src := replace(src,allowed,'''calendario'',''escala'',''configuracoes''');
  execute src;
end
$patch$;

revoke all on function sp_private.staff_sector(text),
  sp_private.staff_schedule(uuid,jsonb,jsonb),
  sp_private.validate_staff_employee(jsonb) from public, anon, authenticated;

notify pgrst,'reload schema';
commit;
