-- Staff records and weekly drafts are separated from customer-facing calendars.
create table public.staff_sectors (
  company_id uuid not null references public.companies(id),
  id uuid not null default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 80),
  sunday_minimum integer check (sunday_minimum between 0 and 500),
  sunday_maximum integer check (sunday_maximum between 0 and 500),
  version bigint not null default 1 check (version > 0),
  primary key (company_id, id),
  check (sunday_minimum <= sunday_maximum)
);
create unique index staff_sectors_company_name on public.staff_sectors(company_id, lower(name));

create table public.staff_employees (
  company_id uuid not null references public.companies(id),
  id uuid not null default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 120),
  category text not null default '' check (length(category) <= 80),
  sector_id uuid,
  cpf text check (cpf ~ '^[0-9]{11}$'),
  employment_date date,
  sunday_rule text not null default 'any' check (sunday_rule in ('any','always','never','alternate')),
  sunday_anchor date,
  active boolean not null default true,
  version bigint not null default 1 check (version > 0),
  primary key (company_id, id),
  foreign key (company_id, sector_id) references public.staff_sectors(company_id, id),
  check (sunday_rule <> 'alternate' or (sunday_anchor is not null and extract(isodow from sunday_anchor) = 7))
);
create unique index staff_employees_company_cpf on public.staff_employees(company_id, cpf) where cpf is not null;
create index staff_employees_sector on public.staff_employees(company_id, sector_id);

create table public.staff_models (
  company_id uuid not null references public.companies(id),
  id uuid not null default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 100),
  active boolean not null default false,
  data jsonb not null check (jsonb_typeof(data) = 'object'),
  version bigint not null default 1 check (version > 0),
  primary key (company_id, id)
);
create unique index staff_models_company_name on public.staff_models(company_id, lower(name));
create unique index staff_models_company_active on public.staff_models(company_id) where active;

create table public.staff_weeks (
  company_id uuid not null references public.companies(id),
  week date not null check (extract(isodow from week) = 1),
  data jsonb not null check (jsonb_typeof(data) = 'object'),
  version bigint not null default 1 check (version > 0),
  primary key (company_id, week)
);

alter table public.staff_employees enable row level security;
alter table public.staff_sectors enable row level security;
alter table public.staff_models enable row level security;
alter table public.staff_weeks enable row level security;
revoke all on public.staff_employees, public.staff_sectors, public.staff_models, public.staff_weeks
  from public, anon, authenticated;

-- The existing signal policy grants active owners/admins access to a resource without a module.
alter table public.resource_changes drop constraint resource_changes_resource_check;
alter table public.resource_changes add constraint resource_changes_resource_check
  check (resource = 'staff' or sp_private.module_for(resource) is not null);

create function sp_private.staff_track_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  changed jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  company uuid := (changed->>'company_id')::uuid;
  record_key text := coalesce(changed->>'id', changed->>'week', 'default');
  mutation text;
begin
  -- Echo a valid request identifier for client cache correlation only.
  begin
    mutation := lower(nullif(current_setting('request.headers',true),'')::jsonb->>'x-sp-mutation-id');
  exception when invalid_text_representation then
    mutation := null;
  end;
  if mutation !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    mutation := null;
  end if;
  insert into public.audit_log(company_id,actor_id,resource,record_id,action,version)
  values (company,auth.uid(),tg_table_name,record_key,lower(tg_op),(changed->>'version')::bigint);

  insert into public.resource_changes(company_id,resource,revision,updated_at,mutation_id)
  values (company,'staff',1,clock_timestamp(),mutation)
  on conflict (company_id,resource) do update
    set revision = resource_changes.revision + 1, updated_at = excluded.updated_at,
      mutation_id = excluded.mutation_id;
  return null;
end $$;
revoke all on function sp_private.staff_track_change() from public, anon, authenticated;
create trigger staff_signal after insert or update or delete on public.staff_sectors
for each row execute function sp_private.staff_track_change();
create trigger staff_signal after insert or update or delete on public.staff_employees
for each row execute function sp_private.staff_track_change();
create trigger staff_signal after insert or update or delete on public.staff_models
for each row execute function sp_private.staff_track_change();
create trigger staff_signal after insert or update or delete on public.staff_weeks
for each row execute function sp_private.staff_track_change();

create function sp_private.staff_require_admin(company uuid) returns void
language plpgsql stable set search_path = '' as $$
begin
  if not exists (
    select 1 from public.memberships
    where company_id = company and user_id = auth.uid() and active and role in ('owner','admin')
  ) then
    raise exception 'Acesso à escala reservado à administração da empresa.' using errcode = '42501';
  end if;
end $$;

create function sp_private.staff_employee_json(employee public.staff_employees) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id',employee.id,'name',employee.name,'category',employee.category,
    'sectorId',employee.sector_id,'cpf',employee.cpf,'employmentDate',employee.employment_date,
    'sundayRule',employee.sunday_rule,'sundayAnchor',employee.sunday_anchor,
    'active',employee.active,'_version',employee.version);
$$;

create function sp_private.staff_sector_json(sector public.staff_sectors) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id',sector.id,'name',sector.name,'sundayMinimum',sector.sunday_minimum,
    'sundayMaximum',sector.sunday_maximum,'_version',sector.version);
$$;

create function sp_private.staff_model_json(model public.staff_models) returns jsonb
language sql stable set search_path = '' as $$
  select model.data || jsonb_build_object('id',model.id,'name',model.name,'active',model.active,'_version',model.version);
$$;

create function sp_private.staff_time_minutes(value text) returns integer
language sql immutable set search_path = '' as $$
  select case when value ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    then left(value,2)::integer * 60 + right(value,2)::integer end;
$$;

create function sp_private.staff_clock(minutes integer) returns text
language sql immutable set search_path = '' as $$
  select lpad((minutes / 60)::text,2,'0') || ':' || lpad((minutes % 60)::text,2,'0');
$$;

create function sp_private.staff_normalize_settings(record jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  weekly text := record->>'weeklyMinutes';
  opening jsonb := record->'openingHours';
  normalized_opening jsonb := '{}'::jsonb;
  protected_days jsonb;
  day_number integer;
  opening_item jsonb;
  opens text;
  closes text;
begin
  if jsonb_typeof(record->'weeklyMinutes') is distinct from 'number'
     or coalesce(weekly,'') !~ '^[0-9]{1,4}$' then
    raise exception 'Informe a carga semanal em minutos inteiros.';
  end if;
  if weekly::integer not between 1 and 5040 then
    raise exception 'A carga semanal deve estar entre 1 e 5.040 minutos.';
  end if;
  if jsonb_typeof(opening) is distinct from 'object'
     or jsonb_typeof(record->'noOffDays') is distinct from 'array' then
    raise exception 'Informe o horário e os dias sem folga da empresa.';
  end if;
  if exists (select 1 from jsonb_array_elements(record->'noOffDays') as day(value)
             where value::text !~ '^[1-7]$') then
    raise exception 'Dia sem folga inválido.';
  end if;
  select coalesce(jsonb_agg(unique_days.day_number order by unique_days.day_number),'[]'::jsonb) into protected_days
  from (select distinct value::text::integer as day_number
        from jsonb_array_elements(record->'noOffDays')) as unique_days;

  for day_number in 1..7 loop
    opening_item := opening->day_number::text;
    if jsonb_typeof(opening_item) is distinct from 'object' then
      raise exception 'Informe os horários de todos os dias da semana.';
    end if;
    opens := nullif(trim(opening_item->>'open'),'');
    closes := nullif(trim(opening_item->>'close'),'');
    if (opens is not null or closes is not null) and
       (sp_private.staff_time_minutes(opens) is null or sp_private.staff_time_minutes(closes) is null
        or sp_private.staff_time_minutes(opens) >= sp_private.staff_time_minutes(closes)) then
      raise exception 'Horário de funcionamento inválido no dia %.', day_number;
    end if;
    normalized_opening := normalized_opening || jsonb_build_object(day_number::text,
      jsonb_build_object('open',opens,'close',closes));
  end loop;
  return jsonb_build_object('weeklyMinutes',weekly::integer,
    'openingHours',normalized_opening,'noOffDays',protected_days);
end $$;

create function sp_private.staff_list(company uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform sp_private.staff_require_admin(company);
  return jsonb_build_object(
    'employees',coalesce((select jsonb_agg(sp_private.staff_employee_json(e) order by lower(e.name),e.id)
      from public.staff_employees e where e.company_id = company),'[]'::jsonb),
    'sectors',coalesce((select jsonb_agg(sp_private.staff_sector_json(s) order by lower(s.name),s.id)
      from public.staff_sectors s where s.company_id = company),'[]'::jsonb),
    'models',coalesce((select jsonb_agg(sp_private.staff_model_json(m) order by m.active desc,lower(m.name),m.id)
      from public.staff_models m where m.company_id = company),'[]'::jsonb),
    'settings',(select sp_private.staff_model_json(m) from public.staff_models m where m.company_id = company and m.active)
  );
end $$;

create function sp_private.staff_check_version(current_version bigint, expected_version bigint) returns void
language plpgsql immutable set search_path = '' as $$
begin
  if current_version is distinct from expected_version then
    raise exception 'O registro foi alterado em outra sessão. Reabra para continuar.' using errcode = '40001';
  end if;
end $$;

create function sp_private.staff_save(company uuid, resource text, record jsonb, expected_version bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  record_id uuid;
  record_name text := trim(coalesce(record->>'name',''));
  version_found bigint;
  normalized jsonb;
  employee public.staff_employees%rowtype;
  sector public.staff_sectors%rowtype;
  model public.staff_models%rowtype;
  active_model public.staff_models%rowtype;
  make_active boolean;
  employee_sector uuid;
  employee_cpf text := nullif(trim(record->>'cpf'),'');
  employee_start_date text := nullif(trim(record->>'employmentDate'),'');
  employee_sunday_anchor text := nullif(trim(record->>'sundayAnchor'),'');
  employee_sunday_rule text := coalesce(nullif(record->>'sundayRule',''),'any');
  employee_category text := trim(coalesce(record->>'category',''));
  on_staff boolean := true;
  minimum_text text := nullif(record->>'sundayMinimum','');
  maximum_text text := nullif(record->>'sundayMaximum','');
begin
  perform sp_private.staff_require_admin(company);
  if jsonb_typeof(record) is distinct from 'object' then
    raise exception 'Registro de equipe inválido.';
  end if;

  -- A single tenant lock makes first writes and version checks safe under concurrent requests.
  perform 1 from public.companies where id = company for update;

  record_id := nullif(record->>'id','')::uuid;
  if resource = 'model' then
    if length(record_name) not between 1 and 100 then raise exception 'Informe o nome do modelo de escala.'; end if;
    if record ? 'active' and jsonb_typeof(record->'active') is distinct from 'boolean' then
      raise exception 'Situação do modelo inválida.';
    end if;
    normalized := sp_private.staff_normalize_settings(record);
    if record_id is not null then
      select m.* into model from public.staff_models m where m.company_id = company and m.id = record_id;
      if not found then raise exception 'Modelo de escala não encontrado.'; end if;
    end if;
    perform sp_private.staff_check_version(model.version,expected_version);
    make_active := coalesce((record->>'active')::boolean,model.active,false);
    if make_active and not coalesce(model.active,false) then
      select m.* into active_model from public.staff_models m where m.company_id = company and m.active;
      if active_model.id is distinct from nullif(record->>'activeModelId','')::uuid
        or active_model.version is distinct from nullif(record->>'activeModelVersion','')::bigint then
        raise exception 'O modelo ativo mudou em outra sessão. Reabra para continuar.' using errcode = '40001';
      end if;
      if active_model.id is not null then
        update public.staff_models m set active = false, version = m.version + 1
        where m.company_id = company and m.id = active_model.id;
      end if;
    end if;
    if record_id is null then
      insert into public.staff_models(company_id,name,active,data) values (company,record_name,make_active,normalized)
      returning * into model;
    else
      update public.staff_models m set name = record_name, active = make_active, data = normalized, version = m.version + 1
      where m.company_id = company and m.id = record_id returning * into model;
    end if;
    return sp_private.staff_model_json(model);
  end if;

  if resource = 'sector' then
    if length(record_name) not between 1 and 80 then raise exception 'Informe o nome do setor.'; end if;
    if coalesce(minimum_text,'0') !~ '^[0-9]{1,3}$' or coalesce(maximum_text,'0') !~ '^[0-9]{1,3}$' then
      raise exception 'Informe limites inteiros de funcionários para o domingo.';
    end if;
    if minimum_text::integer > 500 or maximum_text::integer > 500 or minimum_text::integer > maximum_text::integer then
      raise exception 'Os limites de domingo devem estar entre 0 e 500, com mínimo até o máximo.';
    end if;
    if record_id is null then
      perform sp_private.staff_check_version(null,expected_version);
      insert into public.staff_sectors(company_id,name,sunday_minimum,sunday_maximum)
      values (company,record_name,minimum_text::integer,maximum_text::integer) returning * into sector;
    else
      select version into version_found from public.staff_sectors where company_id = company and id = record_id;
      if not found then raise exception 'Setor não encontrado.'; end if;
      perform sp_private.staff_check_version(version_found,expected_version);
      update public.staff_sectors set name = record_name,
        sunday_minimum = minimum_text::integer, sunday_maximum = maximum_text::integer, version = version + 1
      where company_id = company and id = record_id returning * into sector;
    end if;
    return sp_private.staff_sector_json(sector);
  end if;

  if resource is distinct from 'employee' then raise exception 'Recurso de equipe inválido.'; end if;
  if length(record_name) not between 1 and 120 or length(employee_category) > 80 then
    raise exception 'Informe um nome válido e uma categoria de até 80 caracteres.';
  end if;
  employee_sector := nullif(record->>'sectorId','')::uuid;
  if employee_sector is not null and not exists (
    select 1 from public.staff_sectors s where s.company_id = company and s.id = employee_sector
  ) then raise exception 'Setor não encontrado nesta empresa.'; end if;
  if employee_cpf is not null then
    if employee_cpf !~ '^([0-9]{11}|[0-9]{3}\.[0-9]{3}\.[0-9]{3}-[0-9]{2})$' then
      raise exception 'Informe o CPF com 11 dígitos.';
    end if;
    employee_cpf := regexp_replace(employee_cpf,'[^0-9]','','g');
  end if;
  if employee_start_date is not null and not sp_private.valid_date(employee_start_date) then
    raise exception 'Data de admissão inválida.';
  end if;
  if employee_sunday_rule not in ('any','always','never','alternate') then raise exception 'Regra de domingo inválida.'; end if;
  if employee_sunday_rule = 'alternate' then
    if not sp_private.valid_date(employee_sunday_anchor) then raise exception 'Informe um domingo de trabalho como referência.'; end if;
    if extract(isodow from employee_sunday_anchor::date) <> 7 then raise exception 'A referência precisa cair em um domingo.'; end if;
  else
    employee_sunday_anchor := null;
  end if;
  if record ? 'active' then
    if jsonb_typeof(record->'active') is distinct from 'boolean' then raise exception 'Situação do funcionário inválida.'; end if;
    on_staff := (record->>'active')::boolean;
  end if;

  if record_id is null then
    perform sp_private.staff_check_version(null,expected_version);
    insert into public.staff_employees(company_id,name,category,sector_id,cpf,employment_date,sunday_rule,sunday_anchor,active)
    values (company,record_name,employee_category,employee_sector,employee_cpf,employee_start_date::date,employee_sunday_rule,employee_sunday_anchor::date,on_staff)
    returning * into employee;
  else
    select version into version_found from public.staff_employees where company_id = company and id = record_id;
    if not found then raise exception 'Funcionário não encontrado.'; end if;
    perform sp_private.staff_check_version(version_found,expected_version);
    update public.staff_employees e set name = record_name, category = employee_category, sector_id = employee_sector,
      cpf = employee_cpf, employment_date = employee_start_date::date, sunday_rule = employee_sunday_rule,
      sunday_anchor = employee_sunday_anchor::date, active = on_staff, version = e.version + 1
    where e.company_id = company and e.id = record_id returning * into employee;
  end if;
  return sp_private.staff_employee_json(employee);
end $$;

create function sp_private.staff_week_roster(company uuid) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'employeeId',e.id,'employeeName',e.name,'sectorId',e.sector_id,'sectorName',s.name,
    'employmentDate',e.employment_date,'sundayRule',e.sunday_rule,'sundayAnchor',e.sunday_anchor
  ) order by lower(e.name),e.id),'[]'::jsonb)
  from public.staff_employees e left join public.staff_sectors s
    on s.company_id = e.company_id and s.id = e.sector_id
  where e.company_id = company and e.active;
$$;

-- 1 = fixed work, -1 = fixed day off, 0 = available for assignment.
create function sp_private.staff_sunday_requirement(employee jsonb, sunday date) returns integer
language sql immutable set search_path = '' as $$
  select case employee->>'sundayRule'
    when 'always' then 1 when 'never' then -1
    when 'alternate' then
      case when mod((sunday - (employee->>'sundayAnchor')::date) / 7,2) = 0 then 1 else -1 end
    else 0 end;
$$;

create function sp_private.staff_sunday_assignments(week_start date, roster jsonb, sectors jsonb) returns uuid[]
language sql immutable set search_path = '' as $$
  with eligible as (
    select (employee->>'employeeId')::uuid as employee_id,
      employee->>'sectorId' as sector_id,
      sp_private.staff_sunday_requirement(employee,week_start + 6) as requirement
    from jsonb_array_elements(roster) as employee
    where coalesce((employee->>'employmentDate')::date,week_start) <= week_start + 6
  ), ranked as (
    select *,
      count(*) filter (where requirement = 1) over (partition by sector_id) as fixed_count,
      count(*) filter (where requirement = 0) over (partition by sector_id) as flex_count,
      count(*) filter (where requirement = 0) over (partition by sector_id
        order by md5(employee_id::text || week_start::text),employee_id) as flex_rank
    from eligible
  ), limits as (
    select sector->>'id' as sector_id, (sector->>'sundayMinimum')::integer as minimum,
      (sector->>'sundayMaximum')::integer as maximum
    from jsonb_array_elements(sectors) as sector
  )
  select coalesce(array_agg(ranked.employee_id),'{}'::uuid[])
  from ranked left join limits on limits.sector_id = ranked.sector_id
  where requirement = 1 or (requirement = 0 and flex_rank <= greatest(0,least(
    coalesce(maximum - fixed_count,flex_count),coalesce(minimum - fixed_count,(flex_count + 1) / 2)
  )));
$$;

create function sp_private.staff_generate_entries(week_start date, roster jsonb, sectors jsonb, settings jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare
  employee jsonb;
  sunday_assignments uuid[] := sp_private.staff_sunday_assignments(week_start,roster,sectors);
  employee_id uuid;
  employment_date date;
  protected_days integer[] := array(select value::integer from jsonb_array_elements_text(settings->'noOffDays'));
  weekly_target integer := (settings->>'weeklyMinutes')::integer;
  sundays_worked boolean;
  weekday_off integer;
  shift_count integer;
  remaining_paid integer;
  eligible_hours jsonb;
  days jsonb;
  entries jsonb := '[]'::jsonb;
  day record;
  status text;
  worked integer;
  break_length integer;
  shift_start integer;
  shift_end integer;
  day_key text;
begin
  for employee in select value from jsonb_array_elements(roster) loop
    employee_id := (employee->>'employeeId')::uuid;
    employment_date := (employee->>'employmentDate')::date;
    sundays_worked := employee_id = any(sunday_assignments);
    weekday_off := null;
    days := '{}'::jsonb;
    remaining_paid := weekly_target;
    -- An assigned Sunday trades for an eligible weekday if there is no other rest day.
    if sundays_worked and settings#>>'{openingHours,7,open}' is not null
       and not exists (
         select 1 from generate_series(1,6) as weekday
         where settings->'openingHours'->weekday::text->>'open' is null
           or (employment_date is not null and employment_date > week_start + (weekday - 1))
       ) then
      select weekday into weekday_off from generate_series(1,6) as weekday
      where not weekday = any(protected_days)
      order by md5(employee_id::text || week_start::text || weekday::text) limit 1;
    end if;

    select jsonb_agg(jsonb_build_object('day',weekday,'status',state,'opens',opens,'closes',closes,'capacity',
      case when span > 420 then span - 60 when span > 375 then 360
        when span > 240 then greatest(240,span - 15) else span end
    )), count(*) filter (where state = 'work') into eligible_hours,shift_count
    from (
      select weekday, opens, closes, closes - opens as span,
        case
          when employment_date > week_start + (weekday - 1) then 'unavailable'
          when weekday = 7 and not sundays_worked then
            case when weekday = any(protected_days) then 'unassigned' else 'off' end
          when opens is null then
            case when weekday = any(protected_days) or weekday = 7 then 'unassigned' else 'off' end
          when weekday = weekday_off then 'off'
          else 'work'
        end as state
      from (
        select weekday,
          sp_private.staff_time_minutes(settings->'openingHours'->weekday::text->>'open') as opens,
          sp_private.staff_time_minutes(settings->'openingHours'->weekday::text->>'close') as closes
        from generate_series(1,7) as weekday
      ) as openings
    ) as shifts;

    -- Allocate shorter openings first so their unused allocation flows to longer days.
    for day in
      select * from jsonb_to_recordset(eligible_hours)
        as shift(day integer,status text,opens integer,closes integer,capacity integer)
      order by capacity nulls first, shift.day
    loop
      status := day.status;
      worked := 0;
      break_length := 0;
      shift_start := null;
      shift_end := null;
      if status = 'work' then
        worked := least(day.capacity,(remaining_paid + shift_count - 1) / shift_count);
        remaining_paid := remaining_paid - worked;
        shift_count := shift_count - 1;
        if worked = 0 then
          status := 'unassigned';
        else
          break_length := case when worked > 360 then 60 when worked > 240 then 15 else 0 end;
          if get_byte(decode(md5(employee_id::text || (week_start + (day.day - 1))::text),'hex'),0) % 2 = 0 then
            shift_start := day.opens;
            shift_end := day.opens + worked + break_length;
          else
            shift_end := day.closes;
            shift_start := day.closes - worked - break_length;
          end if;
        end if;
      end if;
      day_key := day.day::text;
      days := days || jsonb_build_object(day_key,jsonb_build_object(
        'date',week_start + (day.day - 1),'status',status,'start',sp_private.staff_clock(shift_start),
        'end',sp_private.staff_clock(shift_end),'breakMinutes',break_length,'workedMinutes',worked
      ));
    end loop;
    entries := entries || jsonb_build_array(jsonb_build_object(
      'employeeId',employee_id,'employeeName',employee->>'employeeName','sectorId',employee->'sectorId',
      'sectorName',employee->'sectorName',
      'days',(select jsonb_agg(days->weekday::text order by weekday) from generate_series(1,7) as weekday),
      'weeklyMinutes',weekly_target - remaining_paid
    ));
  end loop;
  return entries;
end $$;

create function sp_private.staff_week_issues(week_start date, entries jsonb, roster jsonb, sectors jsonb, settings jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare
  issues jsonb := '[]'::jsonb;
  entry jsonb;
  employee jsonb;
  sector jsonb;
  coverage integer;
  weekly_target integer := (settings->>'weeklyMinutes')::integer;
  sunday_status text;
  sunday_rule integer;
begin
  for entry in select value from jsonb_array_elements(entries) loop
    if (entry->>'weeklyMinutes')::integer <> weekly_target then
      issues := issues || to_jsonb(format('%s: carga semanal de %s min para a meta de %s min.',
        entry->>'employeeName',entry->>'weeklyMinutes',weekly_target));
    end if;
    if exists (select 1 from jsonb_array_elements(entry->'days') as day where day->>'status' = 'unassigned') then
      issues := issues || to_jsonb(format('%s: há dia sem escala definida.',entry->>'employeeName'));
    end if;
    if not exists (select 1 from jsonb_array_elements(entry->'days') as day
      where day->>'status' in ('off','unavailable')) then
      issues := issues || to_jsonb(format('%s: não há folga ou indisponibilidade registrada na semana.',entry->>'employeeName'));
    end if;
    sunday_status := entry#>>'{days,6,status}';
    if sunday_status <> 'unavailable' then
      select value into employee from jsonb_array_elements(roster)
      where value->>'employeeId' = entry->>'employeeId';
      sunday_rule := sp_private.staff_sunday_requirement(employee,week_start + 6);
      if (sunday_rule = 1 and sunday_status <> 'work') or (sunday_rule = -1 and sunday_status = 'work') then
        issues := issues || to_jsonb(format('%s: domingo diferente da regra individual.',entry->>'employeeName'));
      end if;
    end if;
  end loop;
  for sector in select value from jsonb_array_elements(sectors) loop
    if sector->>'sundayMinimum' is null and sector->>'sundayMaximum' is null then continue; end if;
    select count(*) into coverage from jsonb_array_elements(entries) as scheduled
    where scheduled->>'sectorId' = sector->>'id' and scheduled#>>'{days,6,status}' = 'work';
    if coverage < (sector->>'sundayMinimum')::integer then
      issues := issues || to_jsonb(format('%s: %s escalado(s) no domingo, mínimo de %s.',
        sector->>'name',coverage,sector->>'sundayMinimum'));
    end if;
    if coverage > (sector->>'sundayMaximum')::integer then
      issues := issues || to_jsonb(format('%s: %s escalado(s) no domingo, máximo de %s.',
        sector->>'name',coverage,sector->>'sundayMaximum'));
    end if;
  end loop;
  return issues;
end $$;

create function sp_private.staff_normalize_entries(week_start date, submitted jsonb, roster jsonb, settings jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare
  normalized jsonb := '[]'::jsonb;
  employee jsonb;
  entry jsonb;
  days jsonb;
  clean_days jsonb;
  day_number integer;
  day_date date;
  employee_start_date date;
  day jsonb;
  status text;
  starts text;
  ends text;
  start_minute integer;
  end_minute integer;
  opens integer;
  closes integer;
  break_text text;
  break_length integer;
  worked integer;
  weekly_total integer;
begin
  if jsonb_typeof(submitted) is distinct from 'array' then
    raise exception 'Envie as linhas da escala.';
  end if;
  if jsonb_array_length(submitted) <> jsonb_array_length(roster) then
    raise exception 'A equipe mudou. Reabra a escala para continuar.' using errcode = '40001';
  end if;
  for employee in select value from jsonb_array_elements(roster) loop
    select value into entry from jsonb_array_elements(submitted)
    where value->>'employeeId' = employee->>'employeeId';
    if not found then raise exception 'Funcionário da escala inválido ou alterado.' using errcode = '40001'; end if;
    days := entry->'days';
    if jsonb_typeof(days) is distinct from 'array' then raise exception 'Envie os sete dias da escala.'; end if;
    if jsonb_array_length(days) <> 7 then raise exception 'Envie os sete dias da escala.'; end if;
    clean_days := '[]'::jsonb;
    weekly_total := 0;
    employee_start_date := (employee->>'employmentDate')::date;
    for day_number in 1..7 loop
      day_date := week_start + (day_number - 1);
      day := days->(day_number - 1);
      if day->>'date' is distinct from to_char(day_date,'YYYY-MM-DD') then
        raise exception '%: data fora da semana de escala.',employee->>'employeeName';
      end if;
      status := day->>'status';
      if status is null or status not in ('work','off','unavailable','unassigned') then
        raise exception 'Situação de escala inválida.';
      end if;
      if status = 'off' and settings->'noOffDays' @> jsonb_build_array(day_number) then
        raise exception '%: % está configurado como dia sem folga.',employee->>'employeeName',day_date;
      end if;
      if day_date < employee_start_date and status not in ('unavailable','unassigned') then
        raise exception '%: % é anterior à admissão.',employee->>'employeeName',day_date;
      end if;
      starts := null;
      ends := null;
      break_length := 0;
      worked := 0;
      if status = 'work' then
        starts := day->>'start';
        ends := day->>'end';
        start_minute := sp_private.staff_time_minutes(starts);
        end_minute := sp_private.staff_time_minutes(ends);
        opens := sp_private.staff_time_minutes(settings->'openingHours'->day_number::text->>'open');
        closes := sp_private.staff_time_minutes(settings->'openingHours'->day_number::text->>'close');
        if start_minute is null or end_minute is null or opens is null or closes is null
          or start_minute < opens or end_minute > closes or start_minute >= end_minute then
          raise exception '%: turno inválido ou fora do horário de funcionamento em %.',
            employee->>'employeeName',day_date;
        end if;
        break_text := coalesce(day->>'breakMinutes','0');
        if break_text !~ '^[0-9]{1,4}$' then raise exception 'Informe o intervalo em minutos inteiros.'; end if;
        break_length := break_text::integer;
        worked := end_minute - start_minute - break_length;
        if worked <= 0 then raise exception 'O intervalo deve ser menor que o turno.'; end if;
      end if;
      weekly_total := weekly_total + worked;
      clean_days := clean_days || jsonb_build_array(jsonb_build_object('date',day_date,
        'status',status,'start',starts,'end',ends,'breakMinutes',break_length,'workedMinutes',worked));
    end loop;
    normalized := normalized || jsonb_build_array(jsonb_build_object(
      'employeeId',employee->'employeeId','employeeName',employee->>'employeeName',
      'sectorId',employee->'sectorId','sectorName',employee->>'sectorName',
      'days',clean_days,'weeklyMinutes',weekly_total
    ));
  end loop;
  return normalized;
end $$;

create function sp_private.staff_check_week(week_start date) returns void
language plpgsql immutable set search_path = '' as $$
begin
  if week_start is null or not isfinite(week_start) or extract(isodow from week_start) <> 1 then
    raise exception 'Informe a segunda-feira da semana de escala.';
  end if;
end $$;

create function sp_private.staff_week_view(week_start date, document jsonb, week_version bigint) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object(
    'week',week_start,'entries',document->'entries','weeklyMinutes',document->'model'->'weeklyMinutes',
    'modelId',document->'model'->'id','modelName',document->'model'->'name',
    'modelVersion',document->'model'->'_version','issues',document->'issues','_version',week_version
  );
$$;

create function sp_private.staff_week(company uuid, week_start date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  stored public.staff_weeks%rowtype;
  directory jsonb;
  model jsonb;
  roster jsonb;
  sectors jsonb;
  entries jsonb;
begin
  perform sp_private.staff_require_admin(company);
  perform sp_private.staff_check_week(week_start);
  select * into stored from public.staff_weeks where company_id = company and week = week_start;
  if found then return sp_private.staff_week_view(week_start,stored.data,stored.version); end if;
  directory := sp_private.staff_list(company);
  model := directory->'settings';
  if model = 'null'::jsonb then
    return sp_private.staff_week_view(week_start,jsonb_build_object('entries','[]'::jsonb,
      'issues',jsonb_build_array('Ative um modelo antes de gerar a escala.')),null);
  end if;
  sectors := directory->'sectors';
  roster := sp_private.staff_week_roster(company);
  entries := sp_private.staff_generate_entries(week_start,roster,sectors,model);
  return sp_private.staff_week_view(week_start,jsonb_build_object('model',model,'entries',entries,
    'issues',sp_private.staff_week_issues(week_start,entries,roster,sectors,model)),null);
end $$;

create function sp_private.staff_week_save(company uuid, week_start date, submitted jsonb, expected_version bigint,
  expected_model_id uuid, expected_model_version bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  stored public.staff_weeks%rowtype;
  directory jsonb;
  model jsonb;
  roster jsonb;
  sectors jsonb;
  normalized jsonb;
  document jsonb;
begin
  perform sp_private.staff_require_admin(company);
  perform sp_private.staff_check_week(week_start);
  perform 1 from public.companies where id = company for update;
  select * into stored from public.staff_weeks where company_id = company and week = week_start;
  perform sp_private.staff_check_version(stored.version,expected_version);
  if stored.version is null then
    directory := sp_private.staff_list(company);
    model := directory->'settings';
    if model = 'null'::jsonb then raise exception 'Ative um modelo antes de salvar a escala.'; end if;
    if (model->>'id')::uuid is distinct from expected_model_id
      or (model->>'_version')::bigint is distinct from expected_model_version then
      raise exception 'O modelo ativo mudou em outra sessão. Reabra a escala para continuar.' using errcode = '40001';
    end if;
    sectors := directory->'sectors';
    roster := sp_private.staff_week_roster(company);
  else
    model := stored.data->'model';
    sectors := stored.data->'sectors';
    roster := stored.data->'roster';
  end if;
  normalized := sp_private.staff_normalize_entries(week_start,submitted,roster,model);
  document := jsonb_build_object('model',model,'sectors',sectors,'roster',roster,'entries',normalized,
    'issues',sp_private.staff_week_issues(week_start,normalized,roster,sectors,model));
  insert into public.staff_weeks(company_id,week,data) values (company,week_start,document)
  on conflict (company_id,week) do update set data = excluded.data, version = staff_weeks.version + 1
  returning * into stored;
  return sp_private.staff_week_view(week_start,stored.data,stored.version);
end $$;

create function public.sp_staff_list(p_company_id uuid) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select sp_private.staff_list(p_company_id);
$$;

create function public.sp_staff_save(p_company_id uuid,p_resource text,p_record jsonb,p_expected_version bigint)
returns jsonb language sql security invoker set search_path = '' as $$
  select sp_private.staff_save(p_company_id,p_resource,p_record,p_expected_version);
$$;

create function public.sp_staff_week(p_company_id uuid,p_week date) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select sp_private.staff_week(p_company_id,p_week);
$$;

create function public.sp_staff_week_save(p_company_id uuid,p_week date,p_entries jsonb,p_expected_version bigint,
  p_expected_model_id uuid default null,p_expected_model_version bigint default null)
returns jsonb language sql security invoker set search_path = '' as $$
  select sp_private.staff_week_save(p_company_id,p_week,p_entries,p_expected_version,
    p_expected_model_id,p_expected_model_version);
$$;

revoke all on function sp_private.staff_require_admin(uuid),
  sp_private.staff_employee_json(public.staff_employees),sp_private.staff_sector_json(public.staff_sectors),
  sp_private.staff_model_json(public.staff_models),sp_private.staff_time_minutes(text),sp_private.staff_clock(integer),
  sp_private.staff_normalize_settings(jsonb),sp_private.staff_check_version(bigint,bigint),
  sp_private.staff_week_roster(uuid),sp_private.staff_sunday_requirement(jsonb,date),
  sp_private.staff_sunday_assignments(date,jsonb,jsonb),sp_private.staff_generate_entries(date,jsonb,jsonb,jsonb),
  sp_private.staff_week_issues(date,jsonb,jsonb,jsonb,jsonb),sp_private.staff_normalize_entries(date,jsonb,jsonb,jsonb),
  sp_private.staff_check_week(date),sp_private.staff_week_view(date,jsonb,bigint)
  from public, anon, authenticated;
revoke all on function sp_private.staff_list(uuid),sp_private.staff_save(uuid,text,jsonb,bigint),
  sp_private.staff_week(uuid,date),sp_private.staff_week_save(uuid,date,jsonb,bigint,uuid,bigint),
  public.sp_staff_list(uuid),public.sp_staff_save(uuid,text,jsonb,bigint),public.sp_staff_week(uuid,date),
  public.sp_staff_week_save(uuid,date,jsonb,bigint,uuid,bigint)
  from public, anon, authenticated;
grant execute on function sp_private.staff_list(uuid),sp_private.staff_save(uuid,text,jsonb,bigint),
  sp_private.staff_week(uuid,date),sp_private.staff_week_save(uuid,date,jsonb,bigint,uuid,bigint),
  public.sp_staff_list(uuid),public.sp_staff_save(uuid,text,jsonb,bigint),public.sp_staff_week(uuid,date),
  public.sp_staff_week_save(uuid,date,jsonb,bigint,uuid,bigint)
  to authenticated;
notify pgrst, 'reload schema';
