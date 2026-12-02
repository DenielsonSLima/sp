-- Absence periods are managed by the employer and contain only scheduling information.
create table public.staff_absences (
  company_id uuid not null references public.companies(id),
  id uuid not null default gen_random_uuid(),
  employee_id uuid not null,
  kind text not null check (kind in ('vacation','medical','absence')),
  start_date date not null,
  end_date date not null,
  active boolean not null default true,
  version bigint not null default 1 check (version > 0),
  primary key (company_id,id),
  foreign key (company_id,employee_id) references public.staff_employees(company_id,id),
  check (isfinite(start_date) and isfinite(end_date) and start_date <= end_date)
);
create index staff_absences_employee_dates on public.staff_absences(company_id,employee_id,start_date,end_date);
create index staff_absences_active_dates on public.staff_absences(company_id,start_date,end_date) where active;

alter table public.staff_absences enable row level security;
revoke all on public.staff_absences from public,anon,authenticated;
create trigger staff_signal after insert or update or delete on public.staff_absences
for each row execute function sp_private.staff_track_change();

create function sp_private.staff_absence_json(absence_row public.staff_absences, employee_name text)
returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_build_object('id',absence_row.id,'employeeId',absence_row.employee_id,'employeeName',employee_name,
    'kind',absence_row.kind,'startDate',absence_row.start_date,'endDate',absence_row.end_date,
    'active',absence_row.active,'_version',absence_row.version);
$$;

create function sp_private.staff_absences(company uuid, range_start date, range_end date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform sp_private.staff_require_admin(company);
  if (range_start is not null and not isfinite(range_start)) or
    (range_end is not null and not isfinite(range_end)) or range_start > range_end then
    raise exception 'Informe um período de consulta válido.';
  end if;
  return coalesce((
    select jsonb_agg(sp_private.staff_absence_json(a,e.name) order by a.start_date desc,lower(e.name),a.id)
    from public.staff_absences a join public.staff_employees e on (e.company_id,e.id) = (a.company_id,a.employee_id)
    where a.company_id = company and (range_start is null or a.end_date >= range_start)
      and (range_end is null or a.start_date <= range_end)
  ),'[]'::jsonb);
end $$;

create function sp_private.staff_absence_save(company uuid, document jsonb, expected_version bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  record_id uuid;
  employee uuid;
  employee_name text;
  absence_kind text := document->>'kind';
  first_day date;
  last_day date;
  enabled boolean;
  stored public.staff_absences%rowtype;
begin
  perform sp_private.staff_require_admin(company);
  if jsonb_typeof(document) is distinct from 'object' then raise exception 'Registro de afastamento inválido.'; end if;
  if absence_kind is null or absence_kind not in ('vacation','medical','absence') then
    raise exception 'Selecione um tipo de afastamento.';
  end if;
  if not sp_private.valid_date(document->>'startDate') or not sp_private.valid_date(document->>'endDate') then
    raise exception 'Informe as datas de início e fim do afastamento.';
  end if;
  first_day := (document->>'startDate')::date;
  last_day := (document->>'endDate')::date;
  if last_day < first_day then raise exception 'A data de fim deve ser igual ou posterior à data de início.'; end if;
  if document ? 'active' and jsonb_typeof(document->'active') is distinct from 'boolean' then
    raise exception 'Situação do afastamento inválida.';
  end if;
  record_id := nullif(document->>'id','')::uuid;
  employee := nullif(document->>'employeeId','')::uuid;

  -- Share the directory/schedule transaction lock so overlap and stale draft checks see one state.
  perform 1 from public.companies where id = company for update;
  if record_id is not null then
    select a.* into stored from public.staff_absences a where a.company_id = company and a.id = record_id;
    if not found then raise exception 'Afastamento não encontrado.'; end if;
  end if;
  perform sp_private.staff_check_version(stored.version,expected_version);
  select e.name into employee_name from public.staff_employees e where e.company_id = company and e.id = employee;
  if not found then raise exception 'Funcionário não encontrado nesta empresa.'; end if;
  enabled := coalesce((document->>'active')::boolean,stored.active,true);
  if enabled and exists (
    select 1 from public.staff_absences a
    where a.company_id = company and a.employee_id = employee and a.active
      and a.id is distinct from record_id and a.start_date <= last_day and a.end_date >= first_day
  ) then raise exception 'Já existe um afastamento ativo para este funcionário nesse período.'; end if;
  if record_id is null then
    insert into public.staff_absences(company_id,employee_id,kind,start_date,end_date,active)
    values (company,employee,absence_kind,first_day,last_day,enabled) returning * into stored;
  else
    update public.staff_absences a set employee_id = employee, kind = absence_kind,
      start_date = first_day, end_date = last_day, active = enabled, version = a.version + 1
    where a.company_id = company and a.id = record_id returning * into stored;
  end if;
  return sp_private.staff_absence_json(stored,employee_name);
end $$;

alter table public.staff_sectors add column check_opening_coverage boolean not null default false;

create or replace function sp_private.staff_sector_json(sector public.staff_sectors) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id',sector.id,'name',sector.name,'sundayMinimum',sector.sunday_minimum,
    'sundayMaximum',sector.sunday_maximum,'checkOpeningCoverage',sector.check_opening_coverage,'_version',sector.version);
$$;

create function sp_private.staff_save_sector(company uuid, document jsonb, expected_version bigint)
returns jsonb language plpgsql set search_path = '' as $$
declare
  record_id uuid := nullif(document->>'id','')::uuid;
  record_name text := trim(coalesce(document->>'name',''));
  minimum_text text := nullif(document->>'sundayMinimum','');
  maximum_text text := nullif(document->>'sundayMaximum','');
  coverage boolean;
  sector public.staff_sectors%rowtype;
begin
  perform sp_private.staff_require_admin(company);
  if length(record_name) not between 1 and 80 then raise exception 'Informe o nome do setor.'; end if;
  if coalesce(minimum_text,'0') !~ '^[0-9]{1,3}$' or coalesce(maximum_text,'0') !~ '^[0-9]{1,3}$' then
    raise exception 'Informe limites inteiros de funcionários para o domingo.';
  end if;
  if minimum_text::integer > 500 or maximum_text::integer > 500 or minimum_text::integer > maximum_text::integer then
    raise exception 'Os limites de domingo devem estar entre 0 e 500, com mínimo até o máximo.';
  end if;
  if document ? 'checkOpeningCoverage' and jsonb_typeof(document->'checkOpeningCoverage') is distinct from 'boolean' then
    raise exception 'A verificação de cobertura deve estar marcada ou desmarcada.';
  end if;

  perform 1 from public.companies where id = company for update;
  if record_id is not null then
    select * into sector from public.staff_sectors where company_id = company and id = record_id;
    if not found then raise exception 'Setor não encontrado.'; end if;
  end if;
  perform sp_private.staff_check_version(sector.version,expected_version);
  coverage := coalesce((document->>'checkOpeningCoverage')::boolean,sector.check_opening_coverage,false);
  if record_id is null then
    insert into public.staff_sectors(company_id,name,sunday_minimum,sunday_maximum,check_opening_coverage)
    values (company,record_name,minimum_text::integer,maximum_text::integer,coverage) returning * into sector;
  else
    update public.staff_sectors set name = record_name,sunday_minimum = minimum_text::integer,
      sunday_maximum = maximum_text::integer,check_opening_coverage = coverage,version = version + 1
    where company_id = company and id = record_id returning * into sector;
  end if;
  return sp_private.staff_sector_json(sector);
end $$;
revoke all on function sp_private.staff_save_sector(uuid,jsonb,bigint) from public,anon,authenticated;

create or replace function sp_private.staff_normalize_settings(record jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  weekly text := record->>'weeklyMinutes';
  opening jsonb := record->'openingHours';
  work_days jsonb := record->'workingDays';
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
  if jsonb_typeof(work_days) is distinct from 'number' or work_days::text not in ('5','6') then
    raise exception 'Selecione cinco ou seis dias trabalhados por semana.';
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
  return jsonb_build_object('weeklyMinutes',weekly::integer,'workingDays',work_days,
    'openingHours',normalized_opening,'noOffDays',protected_days);
end $$;


create or replace function sp_private.staff_model_json(model public.staff_models) returns jsonb
language sql stable set search_path = '' as $$
  select model.data || jsonb_build_object('id',model.id,'name',model.name,'active',model.active,
    'workingDays',coalesce(model.data->'workingDays','6'::jsonb),'_version',model.version);
$$;

-- An omitted field preserves an existing model. New rows default to the 5x2 model.
alter function sp_private.staff_save(uuid,text,jsonb,bigint) rename to staff_save_records;
revoke all on function sp_private.staff_save_records(uuid,text,jsonb,bigint) from public,anon,authenticated;
create function sp_private.staff_save(company uuid, resource text, document jsonb, expected_version bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  work_days jsonb;
begin
  if resource = 'sector' and jsonb_typeof(document) = 'object' then
    return sp_private.staff_save_sector(company,document,expected_version);
  end if;
  if resource = 'model' and jsonb_typeof(document) = 'object' and not document ? 'workingDays' then
    perform sp_private.staff_require_admin(company);
    if nullif(document->>'id','') is null then
      work_days := '5'::jsonb;
    else
      select coalesce(m.data->'workingDays','6'::jsonb) into work_days
      from public.staff_models m where m.company_id = company and m.id = (document->>'id')::uuid;
      work_days := coalesce(work_days,'6'::jsonb);
    end if;
    document := document || jsonb_build_object('workingDays',work_days);
  end if;
  return sp_private.staff_save_records(company,resource,document,expected_version);
end $$;
revoke all on function sp_private.staff_save(uuid,text,jsonb,bigint) from public,anon,authenticated;
grant execute on function sp_private.staff_save(uuid,text,jsonb,bigint) to authenticated;
create or replace function public.sp_staff_save(p_company_id uuid,p_resource text,p_record jsonb,p_expected_version bigint)
returns jsonb language sql security invoker set search_path = '' as $$
  select sp_private.staff_save(p_company_id,p_resource,p_record,p_expected_version);
$$;

-- Use only days off duty relevant to the roster and week, without copying an absence reason.
create function sp_private.staff_week_absence_days(company uuid, week_start date, roster jsonb) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_object_agg(member_days.employee_id,member_days.days),'{}'::jsonb)
  from (
    select a.employee_id,jsonb_agg(distinct weekday order by weekday) days
    from public.staff_absences a
    join jsonb_array_elements(roster) as employee on (employee->>'employeeId')::uuid = a.employee_id
    cross join generate_series(1,7) as weekday
    where a.company_id = company and a.active and a.start_date <= week_start + 6 and a.end_date >= week_start
      and week_start + (weekday - 1) between a.start_date and a.end_date
    group by a.employee_id
  ) as member_days;
$$;

create function sp_private.staff_week_inputs(company uuid, week_start date) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  roster jsonb := sp_private.staff_week_roster(company);
  sectors jsonb;
  model jsonb;
  absence_days jsonb;
begin
  select sp_private.staff_model_json(m) into model from public.staff_models m where m.company_id = company and m.active;
  select coalesce(jsonb_agg(sp_private.staff_sector_json(s) order by lower(s.name),s.id),'[]'::jsonb)
    into sectors from public.staff_sectors s where s.company_id = company;
  absence_days := sp_private.staff_week_absence_days(company,week_start,roster);
  return jsonb_build_object('model',model,'roster',roster,'sectors',sectors,'absenceDays',absence_days,
    'draftVersion',encode(sha256(convert_to(jsonb_build_array(week_start,roster,sectors,absence_days)::text,'UTF8')),'hex'));
end $$;

-- Fixed and flexible Sunday coverage both exclude recorded absences.
create or replace function sp_private.staff_sunday_assignments(week_start date, roster jsonb, sectors jsonb)
returns uuid[] language sql immutable set search_path = '' as $$
  with eligible as (
    select (employee->>'employeeId')::uuid as employee_id,
      employee->>'sectorId' as sector_id,
      sp_private.staff_sunday_requirement(employee,week_start + 6) as requirement
    from jsonb_array_elements(roster) as employee
    where coalesce((employee->>'employmentDate')::date,week_start) <= week_start + 6
      and not coalesce((employee->>'sundayUnavailable')::boolean,false)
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

create or replace function sp_private.staff_generate_entries(week_start date, roster jsonb, sectors jsonb, settings jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare
  employee jsonb;
  sunday_assignments uuid[] := sp_private.staff_sunday_assignments(week_start,roster,sectors);
  employee_id uuid;
  employment_date date;
  protected_days integer[] := array(select value::integer from jsonb_array_elements_text(settings->'noOffDays'));
  weekly_target integer := (settings->>'weeklyMinutes')::integer;
  work_day_target integer := coalesce((settings->>'workingDays')::integer,6);
  sundays_worked boolean;
  work_weekdays integer[];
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
    work_weekdays := array(
      select candidate.weekday from (
        select weekday, weekday = any(protected_days) as protected,
          row_number() over (
            order by (weekday = any(protected_days)) desc,
              md5(employee_id::text || week_start::text || weekday::text)
          ) as priority
        from generate_series(1,6) as weekday
        where settings->'openingHours'->weekday::text->>'open' is not null
          and (employment_date is null or employment_date <= week_start + (weekday - 1))
      ) as candidate
      where candidate.protected or candidate.priority <= work_day_target -
        case when sundays_worked and settings#>>'{openingHours,7,open}' is not null then 1 else 0 end
    );
    days := '{}'::jsonb;
    remaining_paid := weekly_target;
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
          when weekday <> 7 and not weekday = any(work_weekdays) then 'off'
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

-- Merge the staffed shift intervals between each day's opening and closing boundaries.
create function sp_private.staff_opening_coverage_issues(week_start date, entries jsonb, sectors jsonb, settings jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  with configured_days as (
    select sector->>'id' as sector_id, sector->>'name' as name, weekday,
      sp_private.staff_time_minutes(settings->'openingHours'->weekday::text->>'open') as opens,
      sp_private.staff_time_minutes(settings->'openingHours'->weekday::text->>'close') as closes
    from jsonb_array_elements(sectors) as sector
    cross join generate_series(1,7) as weekday
    where sector->'checkOpeningCoverage' = 'true'::jsonb
      and settings->'openingHours'->weekday::text->>'open' is not null
  ), intervals as (
    select sector_id,name,weekday,opens as starts,opens as ends from configured_days
    union all
    select sector_id,name,weekday,closes,closes from configured_days
    union all
    select configured.sector_id,configured.name,configured.weekday,
      sp_private.staff_time_minutes(day->>'start'),sp_private.staff_time_minutes(day->>'end')
    from jsonb_array_elements(entries) as employee
    join configured_days configured on configured.sector_id = employee->>'sectorId'
    cross join lateral (select employee->'days'->(configured.weekday - 1) as day) as slot
    where day->>'status' = 'work'
  ), scan as (
    select *, max(ends) over (partition by sector_id,weekday order by starts,ends
      rows between unbounded preceding and 1 preceding) as covered_until
    from intervals
  )
  select coalesce(jsonb_agg(
    format('%s tem período sem cobertura em %s de %s a %s.',
      name,week_start + (weekday - 1),sp_private.staff_clock(covered_until),sp_private.staff_clock(starts))
    order by weekday,lower(name),sector_id,covered_until
  ),'[]'::jsonb)
  from scan where starts > covered_until;
$$;
revoke all on function sp_private.staff_opening_coverage_issues(date,jsonb,jsonb,jsonb) from public,anon,authenticated;

create or replace function sp_private.staff_week_issues(week_start date, entries jsonb, roster jsonb, sectors jsonb, settings jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare
  issues jsonb := '[]'::jsonb;
  entry jsonb;
  employee jsonb;
  sector jsonb;
  coverage integer;
  weekly_target integer := (settings->>'weeklyMinutes')::integer;
  work_day_target integer := coalesce((settings->>'workingDays')::integer,6);
  work_days integer;
  unavailable_days integer;
  sunday_status text;
  sunday_rule integer;
begin
  for entry in select value from jsonb_array_elements(entries) loop
    select count(*) filter (where day->>'status' = 'work'),
      count(*) filter (where day->>'status' = 'unavailable')
      into work_days,unavailable_days from jsonb_array_elements(entry->'days') as day;
    if work_days <> work_day_target then
      issues := issues || to_jsonb(
        case when unavailable_days > 0 then
          format('%s tem %s de %s dias trabalhados no modelo, com %s dia(s) de indisponibilidade.',
            entry->>'employeeName',work_days,work_day_target,unavailable_days)
        else format('%s tem %s dia(s) de trabalho escalado(s) e o modelo prevê %s.',
            entry->>'employeeName',work_days,work_day_target) end);
    end if;
    if (entry->>'weeklyMinutes')::integer <> weekly_target then
      issues := issues || to_jsonb(format('%s tem %s min escalados de %s min do modelo.',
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
  return issues || sp_private.staff_opening_coverage_issues(week_start,entries,sectors,settings);
end $$;

create function sp_private.staff_generate_available_week(week_start date, inputs jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  absence_days jsonb := inputs->'absenceDays';
  roster jsonb;
  base_entries jsonb;
begin
  select coalesce(jsonb_agg(employee.value || jsonb_build_object('sundayUnavailable',
    coalesce((absence_days->(employee.value->>'employeeId')) @> '[7]'::jsonb,false))
    order by employee.position),'[]'::jsonb)
    into roster from jsonb_array_elements(inputs->'roster') with ordinality as employee(value,position);
  base_entries := sp_private.staff_generate_entries(week_start,roster,inputs->'sectors',inputs->'model');
  return coalesce((
    select jsonb_agg(entry.value || jsonb_build_object('days',days.normalized,'weeklyMinutes',days.total)
      order by entry.position)
    from jsonb_array_elements(base_entries) with ordinality as entry(value,position)
    cross join lateral (
      select jsonb_agg(
        case when contains_absence then day.value || '{"status":"unavailable","start":null,"end":null,"breakMinutes":0,"workedMinutes":0}'::jsonb
          else day.value end order by day.position
      ) normalized, sum(case when contains_absence then 0 else (day.value->>'workedMinutes')::integer end) total
      from jsonb_array_elements(entry.value->'days') with ordinality as day(value,position)
      cross join lateral (
        select (absence_days->(entry.value->>'employeeId')) @> jsonb_build_array(day.position) as contains_absence
      ) availability
    ) days
  ),'[]'::jsonb);
end $$;

create function sp_private.staff_saved_absence_issues(entries jsonb, absence_days jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select coalesce(jsonb_agg(
    format('%s tem um turno registrado durante um afastamento em %s.',entry->>'employeeName',day.value->>'date')
      order by day.value->>'date',entry->>'employeeName',entry->>'employeeId'
  ),'[]'::jsonb)
  from jsonb_array_elements(entries) as entry
  cross join jsonb_array_elements(entry->'days') with ordinality as day(value,position)
  where day.value->>'status' = 'work' and (absence_days->(entry->>'employeeId')) @> jsonb_build_array(day.position);
$$;

create function sp_private.staff_require_absence_slots(entries jsonb, previous_entries jsonb, absence_days jsonb)
returns void language plpgsql immutable set search_path = '' as $$
declare
  missed_day record;
begin
  select entry->>'employeeName' as employee_name, day.value->>'date' as absence_date into missed_day
  from jsonb_array_elements(entries) as entry
  cross join jsonb_array_elements(entry->'days') with ordinality as day(value,position)
  where day.value->>'status' <> 'unavailable' and
    (absence_days->(entry->>'employeeId')) @> jsonb_build_array(day.position)
    and not exists (
      select 1 from jsonb_array_elements(previous_entries) as previous
      where previous->>'employeeId' = entry->>'employeeId' and previous->'days'->(day.position::integer - 1) = day.value
    )
  order by day.value->>'date',entry->>'employeeId' limit 1;
  if found then
    raise exception '% deve ficar indisponível em % devido ao afastamento registrado.',
      missed_day.employee_name,missed_day.absence_date;
  end if;
end $$;

create or replace function sp_private.staff_week_view(week_start date, document jsonb, week_version bigint) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object(
    'week',week_start,'entries',document->'entries','weeklyMinutes',document->'model'->'weeklyMinutes',
    'workingDays',case when document->'model' is not null then
      coalesce(document->'model'->'workingDays','6'::jsonb) end,
    'modelId',document->'model'->'id','modelName',document->'model'->'name',
    'modelVersion',document->'model'->'_version','issues',document->'issues','_version',week_version
  );
$$;

create or replace function sp_private.staff_week(company uuid, week_start date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  stored public.staff_weeks%rowtype;
  inputs jsonb;
  model jsonb;
  entries jsonb;
  absence_days jsonb;
  issues jsonb;
begin
  perform sp_private.staff_require_admin(company);
  perform sp_private.staff_check_week(week_start);
  select * into stored from public.staff_weeks where company_id = company and week = week_start;
  if found then
    entries := stored.data->'entries';
    absence_days := sp_private.staff_week_absence_days(company,week_start,stored.data->'roster');
    issues := (stored.data->'issues') || sp_private.staff_saved_absence_issues(entries,absence_days);
    return sp_private.staff_week_view(week_start,stored.data || jsonb_build_object('issues',issues),stored.version)
      || jsonb_build_object('draftVersion',null);
  end if;
  inputs := sp_private.staff_week_inputs(company,week_start);
  model := inputs->'model';
  if model = 'null'::jsonb then
    return sp_private.staff_week_view(week_start,jsonb_build_object('entries','[]'::jsonb,
      'issues',jsonb_build_array('Ative um modelo antes de gerar a escala.')),null)
      || jsonb_build_object('draftVersion',null);
  end if;
  entries := sp_private.staff_generate_available_week(week_start,inputs);
  issues := sp_private.staff_week_issues(week_start,entries,inputs->'roster',inputs->'sectors',model);
  return sp_private.staff_week_view(week_start,jsonb_build_object('model',model,'entries',entries,'issues',issues),null)
    || jsonb_build_object('draftVersion',inputs->'draftVersion');
end $$;

-- Replace the former signature so PostgREST always has a single candidate.
drop function public.sp_staff_week_save(uuid,date,jsonb,bigint,uuid,bigint);
drop function sp_private.staff_week_save(uuid,date,jsonb,bigint,uuid,bigint);
create function sp_private.staff_week_save(company uuid, week_start date, submitted jsonb, expected_version bigint,
  expected_model_id uuid, expected_model_version bigint, expected_draft_version text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  stored public.staff_weeks%rowtype;
  inputs jsonb;
  model jsonb;
  roster jsonb;
  sectors jsonb;
  absence_days jsonb;
  normalized jsonb;
  validation_issues jsonb;
  document jsonb;
begin
  perform sp_private.staff_require_admin(company);
  perform sp_private.staff_check_week(week_start);
  perform 1 from public.companies where id = company for update;
  select * into stored from public.staff_weeks where company_id = company and week = week_start;
  perform sp_private.staff_check_version(stored.version,expected_version);
  if stored.version is null then
    inputs := sp_private.staff_week_inputs(company,week_start);
    model := inputs->'model';
    if model = 'null'::jsonb then raise exception 'Ative um modelo antes de salvar a escala.'; end if;
    if (model->>'id')::uuid is distinct from expected_model_id
      or (model->>'_version')::bigint is distinct from expected_model_version then
      raise exception 'O modelo ativo mudou em outra sessão. Reabra a escala para continuar.' using errcode = '40001';
    end if;
    if (inputs->>'draftVersion') is distinct from expected_draft_version then
      raise exception 'O cadastro, o setor ou a disponibilidade da equipe mudou. Reabra a escala para continuar.' using errcode = '40001';
    end if;
    sectors := inputs->'sectors';
    roster := inputs->'roster';
    absence_days := inputs->'absenceDays';
  else
    model := stored.data->'model';
    sectors := stored.data->'sectors';
    roster := stored.data->'roster';
    absence_days := sp_private.staff_week_absence_days(company,week_start,roster);
  end if;
  normalized := sp_private.staff_normalize_entries(week_start,submitted,roster,model);
  perform sp_private.staff_require_absence_slots(normalized,coalesce(stored.data->'entries','[]'::jsonb),absence_days);
  validation_issues := sp_private.staff_week_issues(week_start,normalized,roster,sectors,model);
  document := jsonb_build_object('model',model,'sectors',sectors,'roster',roster,'entries',normalized,'issues',validation_issues);
  insert into public.staff_weeks(company_id,week,data) values (company,week_start,document)
  on conflict (company_id,week) do update set data = excluded.data, version = staff_weeks.version + 1
  returning * into stored;
  return sp_private.staff_week_view(week_start,stored.data || jsonb_build_object('issues',
    validation_issues || sp_private.staff_saved_absence_issues(normalized,absence_days)),stored.version)
    || jsonb_build_object('draftVersion',null);
end $$;

create function public.sp_staff_absences(p_company_id uuid,p_from date default null,p_to date default null)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select sp_private.staff_absences(p_company_id,p_from,p_to);
$$;

create function public.sp_staff_absence_save(p_company_id uuid,p_record jsonb,p_expected_version bigint)
returns jsonb language sql security invoker set search_path = '' as $$
  select sp_private.staff_absence_save(p_company_id,p_record,p_expected_version);
$$;

create function public.sp_staff_week_save(p_company_id uuid,p_week date,p_entries jsonb,p_expected_version bigint,
  p_expected_model_id uuid default null,p_expected_model_version bigint default null,p_expected_draft_version text default null)
returns jsonb language sql security invoker set search_path = '' as $$
  select sp_private.staff_week_save(p_company_id,p_week,p_entries,p_expected_version,
    p_expected_model_id,p_expected_model_version,p_expected_draft_version);
$$;

revoke all on function sp_private.staff_absence_json(public.staff_absences,text),
  sp_private.staff_week_absence_days(uuid,date,jsonb),sp_private.staff_week_inputs(uuid,date),
  sp_private.staff_generate_available_week(date,jsonb),sp_private.staff_saved_absence_issues(jsonb,jsonb),
  sp_private.staff_require_absence_slots(jsonb,jsonb,jsonb)
  from public,anon,authenticated;
revoke all on function sp_private.staff_absences(uuid,date,date),sp_private.staff_absence_save(uuid,jsonb,bigint),
  sp_private.staff_week_save(uuid,date,jsonb,bigint,uuid,bigint,text),
  public.sp_staff_absences(uuid,date,date),public.sp_staff_absence_save(uuid,jsonb,bigint),
  public.sp_staff_week_save(uuid,date,jsonb,bigint,uuid,bigint,text)
  from public,anon,authenticated;
grant execute on function sp_private.staff_absences(uuid,date,date),sp_private.staff_absence_save(uuid,jsonb,bigint),
  sp_private.staff_week_save(uuid,date,jsonb,bigint,uuid,bigint,text),
  public.sp_staff_absences(uuid,date,date),public.sp_staff_absence_save(uuid,jsonb,bigint),
  public.sp_staff_week_save(uuid,date,jsonb,bigint,uuid,bigint,text)
  to authenticated;
notify pgrst, 'reload schema';
