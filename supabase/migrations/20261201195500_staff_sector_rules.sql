begin;

-- Regras por empresa, com exceções por setor. Sem acesso direto ao PostgREST.
create table public.staff_settings (
  company_id uuid not null references public.companies(id),
  id text not null check(id='main'),
  data jsonb not null check(jsonb_typeof(data)='object'),
  version bigint not null default 1 check(version>0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key(company_id,id)
);
alter table public.staff_settings enable row level security;
revoke all on public.staff_settings from public,anon,authenticated;

-- CPF e carteira nunca são parte da ficha de escala ou de um evento Realtime.
create table sp_private.staff_employee_details (
  company_id uuid not null,
  employee_id text not null,
  cpf text check(cpf ~ '^[0-9]{11}$'),
  signed_on date,
  primary key(company_id,employee_id),
  foreign key(company_id,employee_id) references public.employees(company_id,id)
    on delete cascade deferrable initially deferred
);
alter table sp_private.staff_employee_details enable row level security;
revoke all on sp_private.staff_employee_details from public,anon,authenticated;

create function sp_private.staff_admin(company uuid) returns boolean
  language sql stable security invoker set search_path='' as $$
  select exists(select 1 from public.memberships
    where company_id=company and user_id=auth.uid() and active and role in ('owner','admin'))
$$;

create function sp_private.staff_employee_save(company uuid,input jsonb) returns jsonb
  language plpgsql security invoker set search_path='' as $$
declare
  result jsonb := sp_private.validate_staff_employee(input);
  cpf_text text := nullif(btrim(input->>'cpf'),'');
  signed_text text := nullif(btrim(input->>'signedOn'),'');
begin
  if input ? 'cpf' or input ? 'signedOn' then
    if not sp_private.staff_admin(company) then
      raise exception 'Somente a administração pode editar CPF e carteira.' using errcode='42501';
    end if;
    if cpf_text is not null and cpf_text !~ '^(\d{11}|\d{3}\.\d{3}\.\d{3}-\d{2})$' then
      raise exception 'O CPF deve ter 11 dígitos, ou ficar em branco.';
    end if;
    if signed_text is not null and not sp_private.valid_date(signed_text) then
      raise exception 'A data de assinatura da carteira é inválida.';
    end if;
    insert into sp_private.staff_employee_details as detail(company_id,employee_id,cpf,signed_on)
      values(company,input->>'id',regexp_replace(cpf_text,'[^0-9]','','g'),signed_text::date)
      on conflict(company_id,employee_id) do update set
        cpf=case when input ? 'cpf' then excluded.cpf else detail.cpf end,
        signed_on=case when input ? 'signedOn' then excluded.signed_on else detail.signed_on end;
  end if;
  return result;
end
$$;

create function sp_private.staff_employee_read(company uuid,key text) returns jsonb
  language plpgsql stable security invoker set search_path='' as $$
begin
  if not sp_private.staff_admin(company) then
    raise exception 'Somente a administração pode consultar CPF e carteira.' using errcode='42501';
  end if;
  return coalesce((select jsonb_build_object('cpf',cpf,'signedOn',signed_on)
    from sp_private.staff_employee_details where company_id=company and employee_id=key),'{}');
end
$$;

create function sp_private.staff_defaults() returns jsonb
  language sql immutable set search_path='' as $$
  select '{"weekdayOpen":420,"weekdayClose":1140,"sundayOpen":420,"sundayClose":780,
    "weeklyMinutes":2520,"blockedDays":[0,5],"minimum":1}'::jsonb
$$;

create function sp_private.staff_rule_check(rule jsonb) returns jsonb
  language plpgsql immutable set search_path='' as $$
declare
  k text;
  val jsonb;
  base jsonb := sp_private.staff_defaults();
begin
  if jsonb_typeof(rule) is distinct from 'object' then raise exception 'Configuração de escala inválida.'; end if;
  for k,val in select * from jsonb_each(rule) loop
    if not base ? k then raise exception 'Campo de configuração inválido.'; end if;
    if k='blockedDays' then
      if jsonb_typeof(val) is distinct from 'array' then raise exception 'Selecione os dias sem folga.'; end if;
      if jsonb_array_length(val)>5 or exists(select from jsonb_array_elements(val) d where d::text !~ '^[0-6]$')
        or (select count(distinct d) from jsonb_array_elements(val) d) <> jsonb_array_length(val)
        then raise exception 'Deixe pelo menos dois dias disponíveis para folga.'; end if;
    elsif jsonb_typeof(val) is distinct from 'number' or val::text !~ '^[0-9]{1,4}$'
      then raise exception 'Informe horários, jornada e cobertura válidos.';
    end if;
  end loop;
  rule := base || rule;
  if (rule->>'weekdayOpen')::int >= (rule->>'weekdayClose')::int or (rule->>'weekdayClose')::int > 1439
   or (rule->>'sundayOpen')::int >= (rule->>'sundayClose')::int or (rule->>'sundayClose')::int > 1439
   or (rule->>'weeklyMinutes')::int not between 60 and 4320 or (rule->>'minimum')::int > 20
    then raise exception 'Confirme a abertura, o fechamento, a jornada semanal e o mínimo por setor.'; end if;
  return rule;
end
$$;

create function sp_private.staff_settings_check(input jsonb) returns jsonb
  language plpgsql immutable set search_path='' as $$
declare
  common jsonb := sp_private.staff_rule_check(input->'common');
  sectors jsonb := coalesce(input->'sectors','{}');
  k text;
  v jsonb;
begin
  if (input->>'id') is distinct from 'main' or jsonb_typeof(sectors) is distinct from 'object' then
    raise exception 'Configuração de escala inválida.';
  end if;
  for k,v in select * from jsonb_each(sectors) loop
    if not sp_private.staff_sector(k) or jsonb_typeof(v) is distinct from 'object' then
      raise exception 'Setor de escala inválido.';
    end if;
    perform sp_private.staff_rule_check(common || v);
  end loop;
  return jsonb_build_object('common',common,'sectors',sectors);
end
$$;

create function sp_private.staff_settings_for(company uuid) returns jsonb
  language sql stable security invoker set search_path='' as $$
  select coalesce((select data||jsonb_build_object('_version',version) from public.staff_settings where company_id=company and id='main'),
    jsonb_build_object('common',sp_private.staff_defaults(),'sectors','{}'::jsonb))
$$;

create function sp_private.staff_sector_rule(settings jsonb,sector text) returns jsonb
  language sql immutable set search_path='' as $$
  select settings->'common' || coalesce(settings->'sectors'->sector,'{}')
$$;

-- Rascunho 5×2; distribui as folgas permitidas e usa os horários ajustados de cada setor.
create function sp_private.staff_draft(company uuid,settings jsonb) returns jsonb
  language plpgsql stable security invoker set search_path='' as $$
declare
  person record;
  rule jsonb;
  result jsonb := '[]';
  days jsonb;
  off_days int[];
  off_counts int[] := array[0,0,0,0,0,0,0];
  covered int[] := array[0,0,0,0,0,0,0];
  last_sector text := '';
  d int;
  first_min int;
  last_min int;
  span int;
  paid int;
  pause int;
  pause_from int;
  shift_start int;
  weekly int;
  remaining int;
  weekdays int;
  sunday_paid int;
  used_weekdays int;
  ordinal int;
begin
  for person in select id,data->>'sector' as sector from public.employees
    where company_id=company and data->'active'='true'::jsonb
    order by data->>'sector',lower(data->>'name'),id
  loop
    if person.sector<>last_sector then
      off_counts := array[0,0,0,0,0,0,0];
      covered := array[0,0,0,0,0,0,0];
      ordinal := 0;
      last_sector := person.sector;
    end if;
    ordinal := ordinal+1;
    rule := sp_private.staff_sector_rule(settings,person.sector);
    weekly := (rule->>'weeklyMinutes')::int;
    select array_agg(d_idx) into off_days from (
      select d_idx from generate_series(0,6) d_idx
      where not (rule->'blockedDays' @> to_jsonb(array[d_idx]))
      order by off_counts[d_idx+1],d_idx
      limit 2
    ) selected;
    foreach d in array off_days loop off_counts[d+1] := off_counts[d+1]+1; end loop;
    weekdays := case when 6=any(off_days) then 5 else 4 end;
    span := (rule->>'sundayClose')::int-(rule->>'sundayOpen')::int;
    sunday_paid := case when weekdays=5 then 0 else least(weekly-weekdays,case when span>=421 then span-60 when span>=376 then 360 when span>=256 then span-15 when span>=241 then 240 else span end) end;
    remaining := weekly-sunday_paid;
    used_weekdays := 0;
    days := '[]';
    for d in 0..6 loop
      if d=any(off_days) then
        days := days || '[null]'::jsonb;
        continue;
      end if;
      first_min := (rule->>case when d=6 then 'sundayOpen' else 'weekdayOpen' end)::int;
      last_min := (rule->>case when d=6 then 'sundayClose' else 'weekdayClose' end)::int;
      span := last_min-first_min;
      if d=6 then
        paid := sunday_paid;
      else
        paid := remaining/weekdays+case when used_weekdays<remaining%weekdays then 1 else 0 end;
        used_weekdays := used_weekdays+1;
      end if;
      paid := least(paid,case when span>=421 then span-60 when span>=376 then 360 when span>=256 then span-15 when span>=241 then 240 else span end);
      pause := case when paid>360 then 60 when paid>240 then 15 else 0 end;
      shift_start := case when covered[d+1]%2=0 then first_min else last_min-paid-pause end;
      covered[d+1] := covered[d+1]+1;
      pause_from := shift_start + greatest(1,least(paid-1,paid/2 + case when ordinal%2=0 then 25 else -25 end));
      days := days || jsonb_build_array(jsonb_build_object('start',shift_start,'end',shift_start+paid+pause,
        'breakStart',case when pause>0 then pause_from end,'breakEnd',case when pause>0 then pause_from+pause end));
    end loop;
    result := result || jsonb_build_array(jsonb_build_object('employeeId',person.id,'days',days));
  end loop;
  return result;
end
$$;

create function sp_private.staff_schedule_v2(company uuid,input jsonb,previous jsonb) returns jsonb
  language plpgsql stable security invoker set search_path='' as $$
declare
  week_id text := input->>'id';
  settings jsonb := coalesce(previous->'rules',sp_private.staff_settings_for(company));
  entries jsonb := input->'assignments';
  normalized jsonb := '[]';
  normalized_days jsonb;
  alerts jsonb;
  worker jsonb;
  entry jsonb;
  cell jsonb;
  rule jsonb;
  sec text;
  day_nr int;
  first_min int;
  last_min int;
  start_minute int;
  end_minute int;
  break_start int;
  break_end int;
  minutes_worked int;
  days_off int;
  extended_days int;
begin
  if not sp_private.valid_date(week_id) or extract(isodow from week_id::date)<>1 then
    raise exception 'Selecione uma segunda-feira válida.';
  end if;
  if previous is null and input ? 'rulesVersion' and input->>'rulesVersion' is distinct from settings->>'_version' then
    raise exception 'As regras mudaram. Recarregue a semana para conferir antes de salvar.' using errcode='40001';
  end if;
  if input->'generate'='true'::jsonb and previous is null then
    entries := sp_private.staff_draft(company,settings);
  end if;
  if jsonb_typeof(entries) is distinct from 'array' or octet_length(input::text)>524288 then
    raise exception 'Informe os turnos da semana.';
  end if;
  if jsonb_array_length(entries)>400 then raise exception 'Use no máximo 400 funcionários por semana.'; end if;
  if (select count(distinct row->>'employeeId') from jsonb_array_elements(entries) row)<>jsonb_array_length(entries) then
    raise exception 'Há funcionários repetidos ou inválidos na escala.';
  end if;
  for entry in select * from jsonb_array_elements(entries) loop
    select old_row into worker from jsonb_array_elements(coalesce(previous->'assignments','[]')) old_row
      where old_row->>'employeeId'=entry->>'employeeId';
    if not found then
      select data into worker from public.employees where company_id=company and id=entry->>'employeeId' and data->'active'='true'::jsonb;
    end if;
    if worker is null then raise exception 'Funcionário não encontrado na empresa ou não está ativo.'; end if;
    sec := worker->>'sector';
    rule := sp_private.staff_sector_rule(settings,sec);
    if jsonb_typeof(entry->'days') is distinct from 'array' then raise exception 'Informe os sete dias.'; end if;
    if jsonb_array_length(entry->'days')<>7 then raise exception 'Informe os sete dias.'; end if;
    normalized_days := '[]';
    minutes_worked := 0;
    days_off := 0;
    extended_days := 0;
    for day_nr in 0..6 loop
      cell := entry->'days'->day_nr;
      if cell='null'::jsonb then
        if rule->'blockedDays' @> to_jsonb(array[day_nr]) then
          raise exception 'Este setor não permite folga nesse dia. Confira as regras da escala.';
        end if;
        days_off := days_off+1;
        normalized_days := normalized_days || '[null]'::jsonb;
        continue;
      end if;
      if jsonb_typeof(cell) is distinct from 'object'
        or not (cell->>'start' ~ '^[0-9]{1,4}$' and cell->>'end' ~ '^[0-9]{1,4}$') is true
        or (cell->>'breakStart' is not null and cell->>'breakStart' !~ '^[0-9]{1,4}$')
        or (cell->>'breakEnd' is not null and cell->>'breakEnd' !~ '^[0-9]{1,4}$')
        then raise exception 'Preencha entrada, saída e intervalo com horários válidos.'; end if;
      first_min := (rule->>case when day_nr=6 then 'sundayOpen' else 'weekdayOpen' end)::int;
      last_min := (rule->>case when day_nr=6 then 'sundayClose' else 'weekdayClose' end)::int;
      start_minute := (cell->>'start')::int;
      end_minute := (cell->>'end')::int;
      break_start := (cell->>'breakStart')::int;
      break_end := (cell->>'breakEnd')::int;
      if start_minute<first_min or end_minute>last_min or end_minute<=start_minute then
        raise exception 'O turno deve caber no horário de funcionamento do setor.';
      end if;
      if (break_start is null) <> (break_end is null)
        or (break_start is not null and (break_start<=start_minute or break_end>=end_minute or break_start>=break_end))
        then raise exception 'O intervalo deve começar e terminar dentro do turno.'; end if;
      minutes_worked := minutes_worked + end_minute-start_minute-coalesce(break_end-break_start,0);
      if end_minute-start_minute-coalesce(break_end-break_start,0)>480 then extended_days := extended_days+1; end if;
      normalized_days := normalized_days || jsonb_build_array(jsonb_build_object('start',start_minute,'end',end_minute,
        'breakStart',break_start,'breakEnd',break_end));
    end loop;
    normalized := normalized || jsonb_build_array(jsonb_build_object('employeeId',entry->>'employeeId',
      'name',worker->>'name','sector',sec,'days',normalized_days,'minutes',minutes_worked,
      'expectedMinutes',(rule->>'weeklyMinutes')::int,'daysOff',days_off,'extendedDays',extended_days));
  end loop;

  with active_sectors as (
    select distinct staff->>'sector' as sector from jsonb_array_elements(normalized) staff
    union select jsonb_object_keys(settings->'sectors')
  ), rule_days as (
    select sector,d.day,sp_private.staff_sector_rule(settings,sector) cfg
    from active_sectors cross join generate_series(0,6) d(day)
  ), windows as (
    select sector,day,(cfg->>case when day=6 then 'sundayOpen' else 'weekdayOpen' end)::int as opening,
      (cfg->>case when day=6 then 'sundayClose' else 'weekdayClose' end)::int as closing,
      (cfg->>'minimum')::int as target from rule_days
  ), worked as (
    select staff->>'sector' as sector,(ordinality-1)::int as day,(shift->>'start')::int as starts,
      (shift->>'end')::int as ends,(shift->>'breakStart')::int as b_start,(shift->>'breakEnd')::int as b_end
    from jsonb_array_elements(normalized) staff
    cross join lateral jsonb_array_elements(staff->'days') with ordinality r(shift,ordinality)
    where shift<>'null'::jsonb
  ), boundaries as (
    select sector,day,opening as point from windows
    union select sector,day,closing from windows
    union select sector,day,starts from worked
    union select sector,day,ends from worked
    union select sector,day,b_start from worked where b_start is not null
    union select sector,day,b_end from worked where b_end is not null
  ), segments as (
    select sector,day,point as start_min,lead(point) over(partition by sector,day order by point) as end_min
    from boundaries
  ), staffing as (
    select s.sector,s.day,s.start_min,s.end_min,w.target,
      (select count(*) from worked work where work.sector=s.sector and work.day=s.day
        and work.starts<=s.start_min and work.ends>s.start_min
        and (work.b_start is null or s.start_min<work.b_start or s.start_min>=work.b_end)) as staffed
    from segments s join windows w using(sector,day) where s.end_min is not null
  ), runs as (
    select *,start_min-lag(end_min,1,start_min-1) over(partition by sector,day,staffed order by start_min) as gap
    from staffing where staffed<target
  ), numbered as (
    select *,sum((gap<>0)::int) over(partition by sector,day,staffed order by start_min) as band from runs
  )
  select coalesce(jsonb_agg(jsonb_build_object('sector',sector,'day',day,'from',starts,'to',ends,
    'staffed',staffed,'minimum',target) order by day,sector,starts),'[]') into alerts
  from (select sector,day,staffed,target,min(start_min) starts,max(end_min) ends
    from numbered group by sector,day,staffed,target,band) detail;

  return jsonb_build_object('assignments',normalized,'alerts',alerts,'rules',settings);
end
$$;

do $wire$
declare
  src text;
  anchor text;
begin
  src := pg_get_functiondef('sp_private.module_for(text)'::regprocedure);
  anchor := '(''employees'',''staff_schedules'')';
  if strpos(src,anchor)=0 then raise exception 'Mapeamento de escala incompatível.'; end if;
  execute replace(src,anchor,'(''employees'',''staff_schedules'',''staff_settings'')');

  src := pg_get_functiondef('sp_private.assert_resource(text)'::regprocedure);
  anchor := '''staff_schedules'']';
  if strpos(src,anchor)=0 then raise exception 'Recursos de escala incompatíveis.'; end if;
  execute replace(src,anchor,'''staff_schedules'',''staff_settings'']');

  src := pg_get_functiondef('sp_private.validate_record(uuid,text,jsonb,jsonb)'::regprocedure);
  if strpos(src,'return sp_private.validate_staff_employee(input);')=0 or
     strpos(src,'return sp_private.staff_schedule(company,input,old);')=0 then
    raise exception 'Validação de escala incompatível.';
  end if;
  src := replace(src,'return sp_private.validate_staff_employee(input);','return sp_private.staff_employee_save(company,input);');
  execute replace(src,'return sp_private.staff_schedule(company,input,old);',
    'return sp_private.staff_schedule_v2(company,input,old);
    end if;
    if resource = ''staff_settings'' then return sp_private.staff_settings_check(input);');

  src := pg_get_functiondef('sp_private.calculate(uuid,text,jsonb)'::regprocedure);
  anchor := 'if kind in (''hortifruti_line'',''hortifruti'')';
  if strpos(src,anchor)=0 then raise exception 'RPC de cálculo incompatível.'; end if;
  execute replace(src,anchor,'if kind=''staff_schedule_preview'' then
      perform sp_private.require_access(company,''staff_schedules'');
      return sp_private.staff_schedule_v2(company,jsonb_build_object(''id'',input->>''week'',''generate'',true),null);
    elsif kind=''staff_employee_details'' then
      return sp_private.staff_employee_read(company,input->>''id'');
    els'||anchor);
end
$wire$;

create trigger signal_resource_change after insert or update or delete on public.staff_settings
  for each row execute function sp_private.track_resource_change();

revoke all on function sp_private.staff_admin(uuid),sp_private.staff_employee_save(uuid,jsonb),
  sp_private.staff_employee_read(uuid,text),sp_private.staff_defaults(),sp_private.staff_rule_check(jsonb),
  sp_private.staff_settings_check(jsonb),sp_private.staff_settings_for(uuid),sp_private.staff_sector_rule(jsonb,text),
  sp_private.staff_schedule_v2(uuid,jsonb,jsonb),sp_private.staff_draft(uuid,jsonb)
  from public,anon,authenticated;

notify pgrst,'reload schema';
commit;
